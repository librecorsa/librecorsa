/**
 * Headless checks of the game's side of a scheduled race (MultiplayerSyncManager on the race server): it follows the
 * server as a guest follows a host, sends its car only once the race is made, takes nobody else as host meanwhile,
 * and a network stall (the socket delivers in order, so a second of packets lands at once) doesn't throw a car's
 * history away.
 *
 *   npx tsx scripts/verify/verify-race-client.ts
 *
 * The WebSocket, the clock and the config request are stood in for.
 *
 * Dropped connections (`droppedConnections`) run on a virtual clock with the real race server (cloudflare/api/race.ts)
 * on the other end of the socket: how long a drop the entry survives, what it says when it gives up, and that leaving
 * between two tries leaves nothing behind.
 */
import { RaceServer } from '../../cloudflare/api/race';
import type { Env } from '../../cloudflare/api/types';
import { FakeSocket, fakeState } from '../lib/fake-cloudflare';
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

class FakeWebSocket {
  static OPEN = 1;
  static last: FakeWebSocket | null = null;
  readyState = 1;
  binaryType = 'blob';
  sent: (string | ArrayBuffer)[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeWebSocket.last = this;
  }
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  /** A message from the server */
  get(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  /** Another car's state from the server: binary, as the server passes it on */
  getState(data: ArrayBuffer): void {
    this.onmessage?.({ data });
  }
  controls(): { type: string }[] {
    return this.sent.filter((s): s is string => typeof s === 'string').map((s) => JSON.parse(s)).filter((m) => m.ctl).map((m) => m.ctl);
  }
  /** Car states this game sent (binary) */
  states(): ArrayBuffer[] {
    return this.sent.filter((s): s is ArrayBuffer => s instanceof ArrayBuffer);
  }
}

let clock = 10_000;
process.env.NEXT_PUBLIC_ONLINE_API = 'https://librecorsa.test/api';
Object.assign(globalThis, {
  window: globalThis,
  WebSocket: FakeWebSocket,
  fetch: async () => new Response(JSON.stringify({ rooms: true, relay: false, races: true, board: true, raceSlotS: 900 })),
  // This browser's driver key (src/lib/net/driver-key.ts)
  localStorage: { getItem: (k: string) => (k === 'bugesera.driverKey' ? DRIVER_KEY : null), setItem() {} },
});
Object.defineProperty(globalThis.performance, 'now', { value: () => clock });

const SERVER = 'race_server';
const DRIVER_KEY = 'd'.repeat(43);
const tick = () => new Promise((r) => setTimeout(r, 0));

async function main() {
  // After the environment above is in place: the config module reads it as it loads
  const { MultiplayerSyncManager } = await import('../../src/lib/sim/multiplayer-sync');
  const { encodeState, stateInfoJson, PROTOCOL_VERSION, RACE_SERVER_STATE_SEND_HZ } = await import('../../src/lib/net/wire');
  const { RACE_SCHEDULE_VERSION } = await import('../../src/lib/net/race-schedule');
  const { parseRaceWaiting } = await import('../../src/lib/net/race-results');
  const { roomSimRevision } = await import('../../src/lib/sim/v4-realism');
  const binary = (p: Record<string, unknown>) => encodeState(p as never, stateInfoJson(p as never));
  type Internals = {
    peers: Map<string, { mapMs: number | null; snapshots: unknown[]; adaptiveDelayMs: number; jitterMs: number }>;
    hostId: string | null;
    clockSynced: boolean;
  };

  const m = new MultiplayerSyncManager();
  const inner = m as unknown as Internals;
  const me = m.localPeerId;
  m.setIdentity({ name: 'Tester', code: 'TST', color: '#00FF00' }, 'mtr-496r', 'chang');
  const local = { driverCode: 'TST', teamColorHex: '#00FF00', pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 } as Parameters<typeof m.update>[1];
  const starts: string[] = [];
  const aborts: string[] = [];
  let startRule = '';
  m.onRaceStart = (s) => {
    starts.push(s.id);
    startRule = s.collisions;
  };
  m.onRaceAbort = (id) => aborts.push(id);

  m.joinScheduledRace();
  check('joining: the entry is under way', m.inScheduledRace && m.raceStatus.state === 'joining');
  await tick();
  await tick();
  const ws = FakeWebSocket.last!;
  check(
    'the socket goes to the next race, as this car, with a secret, its version, the schedule it follows, that it knows timed races with their pit crew, and its physics',
    /\/api\/races\/next\?peer=peer_\w+&token=[a-f0-9]{36}&v=\d+&sched=\d+&timed=1&pits=1&sim=\d+$/.test(ws.url) &&
      ws.url.endsWith(`&v=${PROTOCOL_VERSION}&sched=${RACE_SCHEDULE_VERSION}&timed=1&pits=1&sim=${roomSimRevision(0, true)}`) &&
      ws.binaryType === 'arraybuffer',
    ws.url.replace(/token=[a-f0-9]*/, 'token=…')
  );

  const startsAt = Date.now() + 60_000;
  const told: unknown[] = [];
  m.onScheduledRace = (r) => told.push(r);
  // The server's clock a minute ahead of this device's: its start is moved onto this clock
  ws.get({ t: 'welcome', now: Date.now() + 60_000, startsMs: startsAt + 60_000, index: 7, race: { trackId: 'chang', vehicle: 'mtr-496r', laps: 5, weekly: true, week: '2026-W49' } });
  check('welcomed: entered, with the start time', m.raceStatus.state === 'joined' && Math.abs((m.raceStatus.startsMs ?? 0) - startsAt) < 50);
  check(
    'and with the race\'s circuit, car and week as the server said them (never from this clock), on this clock',
    m.scheduledRace?.trackId === 'chang' && m.scheduledRace.vehicle === 'mtr-496r' && m.scheduledRace.week === '2026-W49' && Math.abs((m.scheduledRace.startsMs ?? 0) - startsAt) < 50 && told.length === 1,
    JSON.stringify(m.scheduledRace),
  );
  {
    const deviceNow = 1_000_000;
    const look = parseRaceWaiting(
      {
        ok: true,
        now: deviceNow - 90_000,
        waiting: 1,
        names: ['Al'],
        races: [
          { index: 5, startsMs: deviceNow + 60_000, trackId: 'spielberg', vehicle: 'amg-gt3', laps: 5, weekly: false, week: '2026-W49' },
          { index: 6, startsMs: deviceNow + 960_000, trackId: 'okayama', vehicle: 'amg-gt3', car: 'bmw-m4-gt3', laps: 5, weekly: false, week: '2026-W49' },
          { index: 7, trackId: 'x y', vehicle: 'lc26', laps: 5, weekly: true, week: '2026-W49' },
          { index: 8, startsMs: 1, trackId: 'vir', vehicle: 'no-such-car', laps: 5, weekly: false, week: '2026-W49' },
        ],
      },
      deviceNow,
    );
    check(
      'a look at the next races: each on this device\'s clock (the server\'s is 90 s behind), its car named; a malformed one left out',
      look?.races.length === 2 && look.races[0].startsMs === deviceNow + 150_000 && look.races[1].car === 'bmw-m4-gt3' && look.races[0].car === undefined,
      JSON.stringify(look?.races),
    );
    check('an older server\'s answer (no races) still reads', parseRaceWaiting({ waiting: 0, names: [] })?.races.length === 0);
  }
  const lobby = (race: unknown, players: unknown[] = []) => ({
    ctl: { type: 'lobby', lobby: { hostId: SERVER, settings: { trackId: 'chang', laps: 5, collisions: 'ghost_lap1', carClass: 'any', vehicle: 'mtr-496r' }, players, race, proto: PROTOCOL_VERSION } },
    from: SERVER,
  });
  ws.get(lobby(null));
  check('the lobby makes the server the host, and names the race\'s car', inner.hostId === SERVER && m.lobby?.settings.vehicle === 'mtr-496r');
  check('this car introduces itself to it', ws.controls().some((c) => c.type === 'hello'));
  const hello = ws.controls().findIndex((c) => c.type === 'hello');
  const identify = ws.controls().findIndex((c) => c.type === 'identify');
  check('then sends its driver key once, after the hello and never in the address', identify > hello && (ws.controls()[identify] as { driverKey?: string }).driverKey === DRIVER_KEY && !ws.url.includes(DRIVER_KEY));

  // The clock: only the server's pongs set it
  m.update(clock, local);
  const ping = ws.controls().find((c) => c.type === 'ping') as { t0: number } | undefined;
  check('it pings for the clock', ping !== undefined);
  ws.get({ ctl: { type: 'pong', t0: ping?.t0 ?? 0, now: 5_000_000 }, from: 'peer_other', to: me });
  check("another car's pong does not set the race clock", !inner.clockSynced);
  ws.get({ ctl: { type: 'pong', t0: ping?.t0 ?? 0, now: 5_000_000 }, from: SERVER, to: me });
  check("the server's pong does", inner.clockSynced && Math.abs(m.hostNowMs() - 5_000_000) < 5);

  // Waiting in the lobby: no car state goes out
  for (let i = 0; i < 10; i++) {
    clock += 40;
    m.update(clock, local);
  }
  check('waiting for the race, no car state is sent', ws.states().length === 0);

  // A lobby or a start from anyone but the server is nothing
  ws.get({ ctl: { type: 'lobby', lobby: { hostId: 'peer_evil', settings: {}, players: [], race: null } }, from: 'peer_evil' });
  ws.get({ ctl: { type: 'start', start: { id: 'fake', lightsStartHostMs: 1, holdMs: 1, laps: 1, grid: [me] } }, from: 'peer_evil' });
  check('a lobby or a start from another car is ignored', inner.hostId === SERVER && starts.length === 0);

  // The start
  const race = { id: 'race7', lightsStartHostMs: 5_010_000, holdMs: 1000, laps: 5, collisions: 'protected', carClass: 'any', trackId: 'chang', grid: ['peer_other', me], vehicle: 'mtr-496r' };
  ws.get({ ctl: { type: 'start', start: race }, from: SERVER });
  ws.get(lobby(race));
  check('the server\'s start begins the race, once', starts.join() === 'race7');
  check("and carries an open race's contact rule", startRule === 'protected', startRule);
  clock += 40;
  m.update(clock, local);
  check('racing, this car\'s state goes to the server', ws.states().length === 1);

  // Scheduled-race WebSocket send rate is capped to 20 Hz (50 ms) even at 60 fps, cutting DO message load 3x
  const beforeRateCount = ws.states().length;
  for (let i = 0; i < 60; i++) {
    clock += 1000 / 60;
    m.update(clock, local);
  }
  const sentInOneSec = ws.states().length - beforeRateCount;
  check(
    `scheduled-race WebSocket sends at ${RACE_SERVER_STATE_SEND_HZ} Hz (not 60 Hz)`,
    sentInOneSec >= RACE_SERVER_STATE_SEND_HZ - 2 && sentInOneSec <= RACE_SERVER_STATE_SEND_HZ + 2,
    `${sentInOneSec} states/s`,
  );

  // Plain-text "pong" keepalive from edge auto-response is ignored cleanly without disturbing control state
  ws.onmessage?.({ data: 'pong' });
  check('plain-text keepalive "pong" is ignored cleanly', inner.hostId === SERVER && m.inScheduledRace);

  // Another car, at 50 m/s along x, a packet every 40 ms
  const SPEED = 50;
  const t0 = clock;
  const carAt = (t: number) => ({ peerId: 'peer_other', driverCode: 'OTH', teamColorHex: '#FF0000', timestampMs: 900_000 + (t - t0), pos: [(SPEED * (t - t0)) / 1000, 0, 0], quat: [0, 0, 0, 1], linVel: [SPEED, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 1, brake: 0, trackS: 0, speedKmh: 180, seq: Math.round((t - t0) / 40) });
  let x = 0;
  const frame = () => {
    const peer = m.update(clock, local).find((p) => p.peerId === 'peer_other');
    if (peer) x = peer.position.x;
    return peer;
  };
  for (let i = 0; i < 50; i++) {
    clock += 20;
    if (i % 2 === 0) ws.getState(binary(carAt(clock)));
    frame();
  }
  const steady = inner.peers.get('peer_other');
  const offsetBefore = steady?.mapMs ?? NaN;
  check('the other car is drawn about where it is', Math.abs(x - (SPEED * (clock - t0)) / 1000) < 2, `${x.toFixed(1)} m of ${((SPEED * (clock - t0)) / 1000).toFixed(1)}`);

  // The network stalls for 320 ms, then everything it held back lands at once
  const stalledFrom = clock;
  let wentBack = false;
  for (let i = 0; i < 16; i++) {
    clock += 20;
    const before = x;
    frame();
    if (x < before - 0.01) wentBack = true;
  }
  for (let t = stalledFrom + 40; t <= clock; t += 40) ws.getState(binary(carAt(t)));
  const before = x;
  frame();
  const after = inner.peers.get('peer_other');
  check('after a stall and a burst, the car\'s clock is not read as having jumped', Math.abs((after?.mapMs ?? NaN) - offsetBefore) < 60, `${((after?.mapMs ?? NaN) - offsetBefore).toFixed(0)} ms`);
  check('its history is kept', (after?.snapshots.length ?? 0) >= 4, `${after?.snapshots.length} snapshots`);
  for (let i = 0; i < 10; i++) {
    clock += 20;
    if (i % 2 === 0) ws.getState(binary(carAt(clock)));
    const was = x;
    frame();
    if (x < was - 0.01) wentBack = true;
  }
  check('the car never goes backwards through it', !wentBack && x >= before);
  check('and is back where it is', Math.abs(x - (SPEED * (clock - t0)) / 1000) < 2, `${x.toFixed(1)} m of ${((SPEED * (clock - t0)) / 1000).toFixed(1)}`);
  ws.getState(binary({ ...carAt(clock), peerId: me }));
  check("a packet claiming to be this car is not taken for another's", !inner.peers.has(me));

  // Adaptive per-peer jitter buffer expands under arrival jitter spikes (~60..180 ms) and stays bounded
  const baseDelay = inner.peers.get('peer_other')?.adaptiveDelayMs ?? 0;
  let senderT = clock;
  for (let i = 0; i < 40; i++) {
    senderT += 50;
    // Alternate early/late arrivals (+/- 40 ms jitter spike) while sender timestamps stay steady at 20 Hz
    clock += i % 2 === 0 ? 90 : 10;
    ws.getState(binary({ ...carAt(senderT), seq: 100 + i }));
    m.update(clock, local);
  }
  const highJitterPeer = inner.peers.get('peer_other');
  const peakDelay = highJitterPeer?.adaptiveDelayMs ?? 0;
  check(
    'adaptive jitter buffer widens under arrival jitter spikes and stays within 60..180 ms',
    peakDelay > baseDelay + 25 && peakDelay >= 60 && peakDelay <= 180,
    `${baseDelay.toFixed(1)} ms -> ${peakDelay.toFixed(1)} ms (jitter ${(highJitterPeer?.jitterMs ?? 0).toFixed(1)} ms)`,
  );

  // The flag: the finish goes to the server, and only the server's result is taken
  const results: { final: boolean }[] = [];
  m.onRaceResult = (r) => results.push(r);
  m.sendRaceFinish({ type: 'finish', id: 'race7', timeS: 400, penaltyS: 0, laps: 5, bestLapMs: 79_000 });
  check('the finish goes to the race server', ws.controls().some((c) => c.type === 'finish'));
  const row = { peer: me, position: 1, timeS: 400, penaltyS: 0, laps: 5, bestLapMs: 79_000, dnf: false, grid: 2 };
  ws.get({ ctl: { type: 'result', id: 'race7', final: false, rows: [row] }, from: 'peer_other' });
  ws.get({ ctl: { type: 'result', id: 'race7', final: true, rows: [row] }, from: SERVER });
  check("a result from another car is nothing; the server's is taken", results.length === 1 && results[0].final);

  // Leaving
  m.leaveRace();
  check('leaving the race closes the socket and ends the race here', ws.closed && !m.inScheduledRace && m.lobby === null && aborts.join() === 'race7');

  // Refused
  m.joinScheduledRace();
  await tick();
  await tick();
  const again = FakeWebSocket.last!;
  again.get({ t: 'full' });
  check('a full race: told so, and not entered', again.closed && m.raceStatus.state === 'error' && /full/i.test(m.raceStatus.text));

  // A server of another version: told to reload (an older game is refused before it gets this far)
  m.joinScheduledRace();
  await tick();
  await tick();
  const updated = FakeWebSocket.last!;
  updated.get({ t: 'update' });
  check('a server that wants another version: told to reload', updated.closed && m.raceStatus.state === 'error' && /reload/i.test(m.raceStatus.text), m.raceStatus.text);
  m.joinScheduledRace();
  await tick();
  await tick();
  const mismatched = FakeWebSocket.last!;
  mismatched.get({ t: 'welcome', now: Date.now(), startsMs: startsAt, index: 9 });
  mismatched.get({ ctl: { type: 'lobby', lobby: { hostId: SERVER, settings: { trackId: 'chang', laps: 5 }, players: [], race: null, proto: PROTOCOL_VERSION + 1 } }, from: SERVER });
  check("a lobby of another version ends the entry, and says why", mismatched.closed && m.raceStatus.state === 'error' && /reload/i.test(m.raceStatus.text), m.raceStatus.text);

  // Hosting a room leaves the race
  m.joinScheduledRace();
  await tick();
  await tick();
  const third = FakeWebSocket.last!;
  third.get({ t: 'welcome', now: Date.now(), startsMs: startsAt, index: 8 });
  m.hostLocal();
  check('hosting something else leaves the race', third.closed && !m.inScheduledRace && m.raceStatus.state === 'idle');

  // Lost more than 10 min into a race (the config is read again then) and being got back in, then left and joined
  // again before that read heard back: the new entry goes to the next race, not back into the old one
  m.joinScheduledRace();
  await tick();
  await tick();
  const lost = FakeWebSocket.last!;
  lost.get({ t: 'welcome', now: Date.now(), startsMs: startsAt, index: 8 });
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60_000;
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
    await gate;
    return realFetch(...a);
  }) as typeof fetch;
  lost.readyState = 3;
  lost.onclose?.();
  // The retry's config read under way
  await new Promise((r) => setTimeout(r, 600));
  const retryWaiting = FakeWebSocket.last === lost;
  m.leaveScheduledRace();
  m.joinScheduledRace();
  release();
  await new Promise((r) => setTimeout(r, 20));
  globalThis.fetch = realFetch;
  Date.now = realNow;
  const rejoined = FakeWebSocket.last!;
  check(
    'left and joined again while getting back in: the new entry is for the next race',
    retryWaiting && rejoined !== lost && /\/races\/next\?/.test(rejoined.url),
    `${retryWaiting ? '' : 'the retry did not wait for its read; '}${rejoined.url.replace(/token=[a-f0-9]*/, 'token=…')}`
  );
  m.leaveScheduledRace();

  // #295: a browser with no driver key yet makes one for the race, so its result can claim its name
  {
    const saved = new Map<string, string>();
    const realStorage = globalThis.localStorage;
    Object.assign(globalThis, { localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) } });
    const fresh = new MultiplayerSyncManager();
    fresh.setIdentity({ name: 'Newcomer', code: 'NEW', color: '#00FF00' }, 'mtr-496r', 'chang');
    fresh.joinScheduledRace();
    await tick();
    await tick();
    const fws = FakeWebSocket.last!;
    fws.get({ t: 'welcome', now: Date.now(), startsMs: Date.now() + 60_000, index: 9 });
    fws.get(lobby(null));
    const sentKey = (fws.controls().find((c) => c.type === 'identify') as { driverKey?: string } | undefined)?.driverKey;
    check(
      '#295: a browser without a driver key makes one and sends it to the race server',
      typeof sentKey === 'string' && /^[A-Za-z0-9_-]{43}$/.test(sentKey) && saved.get('bugesera.driverKey') === sentKey && !fws.url.includes(sentKey),
      String(sentKey && sentKey.length)
    );
    fresh.leaveScheduledRace();
    Object.assign(globalThis, { localStorage: realStorage });
  }

  // Playtest 4 Dec 2026 #2: an entry whose socket never gets a welcome is not left on "joining" (the card's spinner)
  {
    const { RACE_WELCOME_TIMEOUT_MS } = await import('../../src/lib/sim/multiplayer-sync');
    check('the race server has 10 s to welcome an entry', RACE_WELCOME_TIMEOUT_MS === 10_000, `${RACE_WELCOME_TIMEOUT_MS} ms`);
    const silent = new MultiplayerSyncManager();
    silent.setIdentity({ name: 'Waiter', code: 'WAI', color: '#00FF00' }, 'mtr-496r', 'chang');
    silent.raceWelcomeTimeoutMs = 40;
    const states: string[] = [];
    silent.onRaceStatusChange = (s) => states.push(s.state);
    silent.joinScheduledRace();
    await tick();
    await tick();
    const first = FakeWebSocket.last!;
    await new Promise((r) => setTimeout(r, 60));
    const second = FakeWebSocket.last!;
    check(
      'no welcome in time: that socket is closed and one more is opened, still joining',
      first.closed && second !== first && !second.closed && silent.raceStatus.state === 'joining' && /\/races\/next\?/.test(second.url),
      `${first.closed ? 'closed' : 'open'}, ${second === first ? 'no new socket' : 'new socket'}, ${silent.raceStatus.state}`
    );
    await new Promise((r) => setTimeout(r, 60));
    check(
      'no welcome on the second either: the entry fails, said as the server out of reach',
      second.closed && FakeWebSocket.last === second && silent.raceStatus.state === 'error' && /reach/i.test(silent.raceStatus.text) && !silent.inScheduledRace,
      `${silent.raceStatus.state}: ${silent.raceStatus.text}`
    );
    // A welcome on the second socket enters as usual, and no timer is left to undo it
    silent.joinScheduledRace();
    await tick();
    await tick();
    await new Promise((r) => setTimeout(r, 60));
    const late = FakeWebSocket.last!;
    late.get({ t: 'welcome', now: Date.now(), startsMs: Date.now() + 120_000, index: 11 });
    await new Promise((r) => setTimeout(r, 100));
    check('a welcome on the socket tried again: entered, and it stays entered', silent.raceStatus.state === 'joined' && !late.closed, silent.raceStatus.state);
    silent.leaveScheduledRace();
    // The socket's setup throws after the read (anything in it): the entry fails instead of staying on "joining"
    const RealSocket = globalThis.WebSocket;
    class BrokenSocket extends FakeWebSocket {
      constructor(url: string) {
        super(url);
        Object.defineProperty(this, 'binaryType', {
          get: () => 'blob',
          set: () => {
            throw new Error('broken socket');
          },
        });
      }
    }
    Object.assign(globalThis, { WebSocket: BrokenSocket });
    const realError = console.error;
    console.error = () => {};
    silent.joinScheduledRace();
    await tick();
    await tick();
    await tick();
    console.error = realError;
    Object.assign(globalThis, { WebSocket: RealSocket });
    check('the entry\'s setup throws: it fails and says so, never left joining', silent.raceStatus.state === 'error' && silent.raceStatus.text.length > 0, silent.raceStatus.state);
    check('…and the states said were joining then the error, no stuck spinner', states[states.length - 1] === 'error' && states.includes('joining'));
  }

  await droppedConnections();

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll race client checks passed');
  process.exit(0);
}

/** Scheduled-race entries whose connection drops, against the real race server, on a clock of this suite's own */
async function droppedConnections() {
  const { MultiplayerSyncManager } = await import('../../src/lib/sim/multiplayer-sync');
  const { raceSlot, RACE_COUNTDOWN_MS, RACE_JOIN_CUTOFF_MS } = await import('../../src/lib/net/race-schedule');
  const { scheduledRace } = await import('../../src/lib/net/race-rotation');
  const { raceSeatsOn } = await import('../../src/lib/net/grid-slots');
  const { MAX_RACERS } = await import('../../cloudflare/api/race');

  const SLOT_S = 900;
  // Far enough ahead that the config read by the checks above is stale by then
  const slot = raceSlot(Math.ceil(Date.UTC(2040, 0, 10, 12, 30) / (SLOT_S * 1000)), SLOT_S);
  const pair = scheduledRace(slot.index, SLOT_S);
  /** A message's trip, and how long a socket takes to open or to fail (ms) */
  const TRIP_MS = 50;

  let now = 0;
  let nextId = 1;
  type Timer = { id: number; at: number; fn: () => void; every?: number };
  /** The game's own timers, and the wire's (what is on its way to either end) apart from them */
  let timers: Timer[] = [];
  let wire: Timer[] = [];
  const add = (fn: () => void, ms = 0, every?: number) => {
    timers.push({ id: nextId, at: now + ms, fn, every });
    return nextId++;
  };
  const clear = (id: number) => {
    timers = timers.filter((t) => t.id !== id);
  };
  const later = (fn: () => void) => void wire.push({ id: nextId++, at: now + TRIP_MS, fn });

  /** 'down': sockets and requests fail; 'hang': a new socket neither opens nor closes */
  let net: 'up' | 'down' | 'hang' = 'up';
  let upAt = Infinity;
  /** The server was deployed again meanwhile: it wants another physics revision than this page's */
  let newServer = false;
  let configReads = 0;
  let state = fakeState();
  let server = new RaceServer(state, {} as Env, () => now, 'inline');

  /** The server's end of a socket: what it is sent and its close go to the game's end, a trip later */
  class ServerEnd extends FakeSocket {
    constructor(private game: GameEnd) {
      super();
    }
    send(message: string | ArrayBuffer): void {
      super.send(message);
      later(() => this.game.deliver(message));
    }
    close(code?: number): void {
      if (this.closed !== null) return;
      super.close(code);
      later(() => this.game.lose());
    }
  }

  let sockets: GameEnd[] = [];
  class GameEnd {
    static OPEN = 1;
    readyState = 0;
    binaryType = 'blob';
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    end: ServerEnd | null = null;
    openedAt = now;
    welcomedAt: number | null = null;
    constructor(public url: string) {
      sockets.push(this);
      if (net === 'down') later(() => this.lose());
      else if (net === 'up') later(() => void this.open());
    }
    private async open(): Promise<void> {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.end = new ServerEnd(this);
      const q = new URL(this.url).searchParams;
      await server.connect(this.end, q.get('peer')!, q.get('token')!, slot, q.get('v'), null, q.get('sched'), {}, true, true, newServer ? 'next' : q.get('sim'));
    }
    deliver(data: unknown): void {
      if (this.readyState !== 1) return;
      if (typeof data === 'string' && data.includes('"t":"welcome"')) this.welcomedAt = now;
      this.onmessage?.({ data });
    }
    /** The connection is gone, as the game's end learns it */
    lose(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.();
    }
    send(data: string | ArrayBuffer): void {
      const end = this.end;
      if (!end || this.readyState !== 1) return;
      later(() => {
        if (end.closed !== null) return;
        if (data === 'ping') state.autoPinged(end, now);
        else void server.webSocketMessage(end, data);
      });
    }
    close(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      const end = this.end;
      if (end) later(() => void serverLoses(end));
    }
  }

  /** The server sees a socket close: listed until its handler is done, as in the runtime */
  async function serverLoses(end: ServerEnd): Promise<void> {
    if (end.closed !== null) return;
    end.closed = 1006;
    end.closing = true;
    await server.webSocketClose(end, 1006);
    end.closing = false;
  }

  const flush = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };

  const real = { setTimeout, clearTimeout, setInterval, clearInterval, dateNow: Date.now, fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  Object.assign(globalThis, {
    setTimeout: add,
    clearTimeout: clear,
    setInterval: (fn: () => void, ms: number) => add(fn, ms, ms),
    clearInterval: clear,
    WebSocket: GameEnd,
    fetch: async (...a: Parameters<typeof fetch>) => {
      configReads++;
      if (net !== 'up') throw new Error('offline');
      return real.fetch(...a);
    },
  });
  Date.now = () => now;

  const car = { driverCode: 'TST', teamColorHex: '#00FF00', pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 };

  /** A player entered in a fresh race: in its lobby ten minutes before, or with the grid made and racing */
  async function entered(where: 'lobby' | 'race', beforeStartMs = 10 * 60_000) {
    now = slot.startsMs - (where === 'race' ? RACE_COUNTDOWN_MS + 10_000 : beforeStartMs);
    timers = [];
    wire = [];
    sockets = [];
    net = 'up';
    upAt = Infinity;
    newServer = false;
    state = fakeState();
    server = new RaceServer(state, {} as Env, () => now, 'inline');
    const m = new MultiplayerSyncManager();
    const seen = { starts: 0, aborts: 0, left: [] as string[] };
    m.onRaceStart = () => seen.starts++;
    m.onRaceAbort = () => seen.aborts++;
    m.onLeft = (l) => seen.left.push(l.why);
    m.setIdentity({ name: 'Tester', code: 'TST', color: '#00FF00' }, pair.vehicle, pair.trackId);
    const run = async (ms: number) => {
      const end = now + ms;
      while (now < end) {
        const step = Math.min(end, now + 100);
        for (;;) {
          await flush();
          const next = [...timers, ...wire].filter((t) => t.at <= step).sort((a, b) => a.at - b.at)[0];
          if (!next) break;
          now = Math.max(now, next.at);
          if (next.every) next.at += next.every;
          else {
            clear(next.id);
            wire = wire.filter((t) => t !== next);
          }
          next.fn();
        }
        now = step;
        if (now >= upAt) {
          net = 'up';
          upAt = Infinity;
        }
        if (state.alarmMs !== null && state.alarmMs <= now) {
          state.alarmMs = null;
          await server.alarm();
          await flush();
        }
        clock = now;
        m.update(now, car as never);
        await flush();
      }
    };
    m.joinScheduledRace();
    await run(where === 'race' ? 15_000 : 2000);
    return { m, seen, run };
  }

  /** The connection drops for `ms`: the socket closes under the game, and the server hears of it */
  function drop(ms: number, mode: 'down' | 'hang' = 'down') {
    const ws = sockets[sockets.length - 1];
    const before = sockets.length;
    net = mode;
    upAt = now + ms;
    const at = now;
    if (ws.end) void serverLoses(ws.end);
    // (the server's close is its own: the game's end hears the drop now)
    wire = [];
    ws.lose();
    const seconds = (t: number) => Math.round((t - at) / 10) / 100;
    return {
      opened: () => sockets.slice(before).map((s) => seconds(s.openedAt)),
      back: () => {
        const s = sockets.slice(before).find((x) => x.welcomedAt !== null);
        return s ? seconds(s.welcomedAt!) : null;
      },
      seconds,
    };
  }

  /** Another car in the race, straight on the server */
  async function otherCar(peer: string, token = 'o'.repeat(16)) {
    const ws = new FakeSocket();
    await server.connect(ws, peer, token, slot, String(new URL(sockets[0].url).searchParams.get('v')));
    if (ws.closed === null) await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name: 'Other', code: 'OTH', color: '#FF0000', vehicle: pair.vehicle }, from: peer }));
    return ws;
  }

  const json = (v: unknown) => JSON.stringify(v);

  // How long a drop the entry survives, in the lobby and in the race
  const TRIES = [0.5, 2.05, 5.1, 10.15];
  for (const where of ['lobby', 'race'] as const) {
    for (const [outageS, backS, tries] of [[0.3, 0.6, 1], [1, 2.15, 2], [3, 5.2, 3], [8, 10.25, 4], [12, null, 4], [20, null, 4]] as const) {
      const { m, seen, run } = await entered(where);
      let gaveUp: number | null = null;
      const d = drop(outageS * 1000);
      m.onRaceStatusChange = (s) => {
        if (s.state === 'error') gaveUp ??= d.seconds(now);
      };
      await run(40_000);
      const what = `back ${d.back()} s, out ${gaveUp} s, sockets at ${json(d.opened())}, left ${json(seen.left)}`;
      const spaced = json(d.opened()) === json(TRIES.slice(0, tries));
      if (backS !== null) {
        check(
          `${where}: a ${outageS} s drop: back in the same entry`,
          d.back() === backS && spaced && m.raceStatus.state === 'joined' && seen.left.length === 0 && seen.aborts === 0 && seen.starts === (where === 'race' ? 1 : 0),
          what,
        );
      } else {
        check(
          `${where}: a ${outageS} s drop: out after the four tries, and told why`,
          d.back() === null && spaced && gaveUp === 10.2 && m.raceStatus.text === 'Lost connection to the race.' && json(seen.left) === '["lost_host"]' && seen.aborts === (where === 'race' ? 1 : 0) && timers.length === 0,
          what,
        );
      }
      m.leaveScheduledRace();
    }
  }

  // Two drops in a row: a welcome starts the count of tries again
  {
    const { m, seen, run } = await entered('race');
    const first = drop(8000);
    await run(20_000);
    const second = drop(8000);
    await run(20_000);
    check(
      'two 8 s drops in a row: back both times, four tries each',
      first.back() === 10.25 && second.back() === 10.25 && json(second.opened()) === json(TRIES) && m.raceStatus.state === 'joined' && seen.left.length === 0,
      `${first.back()} s, ${second.back()} s, ${json(second.opened())}`,
    );
    m.leaveScheduledRace();
  }

  // Never got in: said at once as before, one socket, no note
  {
    const { m, seen, run } = await entered('lobby');
    m.leaveScheduledRace();
    await run(1000);
    net = 'down';
    const before = sockets.length;
    m.joinScheduledRace();
    await run(30_000);
    check(
      'an entry that never got in: fails at once as before, no more tries, no note',
      sockets.length === before + 1 && m.raceStatus.state === 'error' && /reach the race server/.test(m.raceStatus.text) && seen.left.length === 0 && timers.length === 0,
      `${sockets.length - before} socket(s), ${m.raceStatus.text}`,
    );
  }

  // The server refuses the comeback: its word, at once, and no more tries
  const refused = async (name: string, text: RegExp, left: string, outageS: number, away: () => Promise<unknown>, beforeStartMs?: number) => {
    const { m, seen, run } = await entered('lobby', beforeStartMs);
    const d = drop(outageS * 1000);
    // (the server has let the old socket go before anyone else arrives)
    await flush();
    await away();
    await run(60_000);
    const tries = TRIES.filter((t) => t <= outageS).length + 1;
    check(
      `refused on the way back (${name}): said, no more tries`,
      d.opened().length === tries && m.raceStatus.state === 'error' && text.test(m.raceStatus.text) && json(seen.left) === json([left]) && timers.length === 0,
      `${d.opened().length} socket(s), ${m.raceStatus.text} ${json(seen.left)}`,
    );
  };
  await refused('closed', /about to start/, 'lost_host', 3, async () => {}, RACE_JOIN_CUTOFF_MS + 4000);
  await refused('started', /already started/, 'lost_host', 8, () => otherCar('peer_other'), RACE_COUNTDOWN_MS + 7000);
  await refused('full', /full/, 'lost_host', 1, async () => {
    for (let i = 0; i < Math.min(MAX_RACERS, raceSeatsOn(pair.trackId)); i++) await otherCar(`peer_${i}`);
  });
  await refused('taken', /another window/, 'lost_host', 1, () => otherCar(new URL(sockets[0].url).searchParams.get('peer')!));
  await refused('update', /[Rr]eload/, 'version', 1, async () => void (newServer = true));

  // Left, or something else chosen, between two tries: nothing is left to open or to hear
  for (const [name, leave] of [
    ['the player leaves', (m: InstanceType<typeof MultiplayerSyncManager>) => m.leaveScheduledRace()],
    ['a room is hosted', (m: InstanceType<typeof MultiplayerSyncManager>) => m.hostLocal()],
    ['the page is torn down', (m: InstanceType<typeof MultiplayerSyncManager>) => m.dispose()],
  ] as const) {
    const { m, seen, run } = await entered('lobby');
    const d = drop(8000);
    await run(1000);
    leave(m);
    await run(30_000);
    check(
      `between two tries ${name}: no socket, timer or message after`,
      d.opened().length === 1 && timers.length === 0 && m.raceStatus.state === 'idle' && seen.left.length === 0,
      `${d.opened().length} socket(s), ${timers.length} timer(s), ${m.raceStatus.state}`,
    );
  }
  {
    const { m, run } = await entered('lobby');
    const d = drop(1000);
    await run(1000);
    m.joinScheduledRace();
    await run(30_000);
    check(
      'between two tries another race is chosen: only the new entry, for the next race',
      d.opened().length === 2 && /\/races\/next\?/.test(sockets[sockets.length - 1].url) && m.raceStatus.state === 'joined',
      `${d.opened().length} socket(s), ${m.raceStatus.state}`,
    );
    m.leaveScheduledRace();
  }

  // The config, read again after ten minutes, unanswered while offline: a failed try, not the end
  {
    const { m, seen, run } = await entered('race');
    await run(11 * 60_000);
    const reads = configReads;
    const d = drop(8000);
    await run(20_000);
    check(
      'offline with the switches due to be read again: the tries go on',
      configReads > reads && d.back() === 10.25 && json(d.opened()) === json(TRIES) && seen.left.length === 0,
      `${configReads - reads} read(s), back ${d.back()} s`,
    );
    m.leaveScheduledRace();
  }

  // A socket on the way back that hangs: the welcome wait and its one more socket, as on the way in
  {
    const { m, seen, run } = await entered('race');
    const d = drop(60_000, 'hang');
    await run(1000);
    const waiting = timers.length;
    await run(30_000);
    check(
      'a comeback that hangs: two sockets 10 s apart, then lost, with no timer left',
      json(d.opened()) === '[0.5,10.5]' && waiting === 2 && m.raceStatus.text === 'Lost connection to the race.' && json(seen.left) === '["lost_host"]' && timers.length === 0,
      `${json(d.opened())}, ${waiting} timers while waiting, ${m.raceStatus.text} ${json(seen.left)}`,
    );
  }
  {
    const { m, seen, run } = await entered('race');
    const d = drop(5000, 'hang');
    await run(40_000);
    check(
      'a comeback that hangs, the network back before the second socket: back',
      d.back() === 10.6 && d.opened().length === 2 && m.raceStatus.state === 'joined' && seen.left.length === 0 && timers.length === 1,
      `back ${d.back()} s, ${timers.length} timer(s)`,
    );
    m.leaveScheduledRace();
  }
  {
    const { m, run } = await entered('race');
    const d = drop(60_000, 'hang');
    await run(5000);
    // The one hanging fails after all: the schedule goes on from there
    net = 'down';
    sockets[sockets.length - 1].lose();
    await run(30_000);
    check(
      'a hanging comeback that then fails: the next tries as scheduled, then out',
      json(d.opened()) === '[0.5,6.5,9.55,14.6]' && m.raceStatus.state === 'error' && timers.length === 0,
      json(d.opened()),
    );
  }
  {
    const { m, seen, run } = await entered('race');
    const d = drop(60_000, 'hang');
    await run(2000);
    const hanging = sockets[sockets.length - 1];
    m.leaveScheduledRace();
    hanging.onmessage?.({ data: JSON.stringify({ t: 'welcome', now, startsMs: now, index: slot.index }) });
    await run(30_000);
    check(
      'left while a comeback hangs: that socket closed, and nothing late is heard',
      hanging.readyState === 3 && d.opened().length === 1 && m.raceStatus.state === 'idle' && seen.left.length === 0 && timers.length === 0,
      `${d.opened().length} socket(s), ${m.raceStatus.state}`,
    );
  }

  Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval, fetch: real.fetch, WebSocket: real.WebSocket });
  Date.now = real.dateNow;
}

void main();
