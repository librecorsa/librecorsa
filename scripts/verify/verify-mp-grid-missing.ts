/**
 * A player the race's grid leaves out (playtest: spawned on the last slot, out of position, among moving cars):
 *
 *  - whoever is not on a race's grid watches it, in a room and in a scheduled race alike (`watchesMpRace`), and a
 *    watched race puts no car of the player's in its standings;
 *  - the game says hello again on a race server's socket opened again: the server keeps a car's name with its socket
 *    (cloudflare/api/race.ts `Entrant`), and makes its grid only from the cars that have one, so a socket lost and
 *    opened again while waiting left the car off the grid.
 *
 *   npx tsx scripts/verify/verify-mp-grid-missing.ts
 *
 * The WebSocket, the clock and the config request are stood in for, as in verify-race-client.ts.
 */
export {};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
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
  constructor(public url: string) {
    FakeWebSocket.last = this;
  }
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  get(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  controls(): { type: string; name?: string }[] {
    return this.sent.filter((s): s is string => typeof s === 'string' && s !== 'ping').map((s) => JSON.parse(s)).filter((m) => m.ctl).map((m) => m.ctl);
  }
}

process.env.NEXT_PUBLIC_ONLINE_API = 'https://librecorsa.test/api';
Object.assign(globalThis, {
  window: globalThis,
  WebSocket: FakeWebSocket,
  fetch: async () => new Response(JSON.stringify({ rooms: true, relay: false, races: true, board: true, raceSlotS: 900 })),
  localStorage: { getItem: (k: string) => (k === 'bugesera.driverKey' ? 'd'.repeat(43) : null), setItem() {} },
});

const SERVER = 'race_server';
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { MultiplayerSyncManager } = await import('../../src/lib/sim/multiplayer-sync');
  const { PROTOCOL_VERSION } = await import('../../src/lib/net/wire');
  const session = await import('../../src/lib/sim/race-session');
  const { MultiplayerRace } = session;
  const watchesMpRace = (session as { watchesMpRace?: (start: { grid: string[] }, me: string, watch?: boolean) => boolean }).watchesMpRace;

  console.log('\n-- Not on the grid: the race is watched');
  check('the rule is there to ask (race-session.ts watchesMpRace)', typeof watchesMpRace === 'function');
  if (watchesMpRace) {
    const start = { grid: ['peer_a', 'peer_b'] };
    check('a car on the grid drives', watchesMpRace(start, 'peer_a') === false);
    check('a car the grid leaves out watches (a room and a scheduled race alike)', watchesMpRace(start, 'peer_late') === true);
    check('a car that can\'t come back watches, on the grid or not', watchesMpRace(start, 'peer_a', true) === true);
  }
  {
    const start = { id: 'r1', lightsStartHostMs: 0, holdMs: 0, laps: 3, collisions: 'protected' as const, carClass: 'any' as const, trackId: 'chang', grid: ['peer_a', 'peer_b'] };
    const roster = [
      { peerId: 'peer_a', name: 'A', code: 'AAA', color: '#111111' },
      { peerId: 'peer_b', name: 'B', code: 'BBB', color: '#222222' },
    ];
    const profile = { name: 'Late', code: 'LAT', color: '#333333' };
    const driving = new MultiplayerRace(start, 4000, 'peer_late', profile, roster, {});
    check('a car off the grid has no slot of its own (gridSlot is the one after the last)', driving.gridSlot === 2, `slot ${driving.gridSlot}`);
    const watching = new MultiplayerRace(start, 4000, 'peer_late', profile, roster, { spectating: watchesMpRace?.(start, 'peer_late') ?? false });
    check('a watched race has no car of the player\'s in it', watching.spectating === true);
  }

  console.log('\n-- A race server\'s socket opened again: the car says who it is again');
  const m = new MultiplayerSyncManager();
  m.setIdentity({ name: 'Tester', code: 'TST', color: '#00FF00' }, 'mtr-496r', 'chang');
  m.joinScheduledRace();
  await tick();
  await tick();
  const first = FakeWebSocket.last!;
  const welcome = () => ({ t: 'welcome', now: Date.now(), startsMs: Date.now() + 120_000, index: 7, race: { trackId: 'chang', vehicle: 'mtr-496r', laps: 5, weekly: true, week: '2026-W49' } });
  const lobby = (players: unknown[]) => ({
    ctl: { type: 'lobby', lobby: { hostId: SERVER, settings: { trackId: 'chang', laps: 5, collisions: 'protected', carClass: 'any', vehicle: 'mtr-496r' }, players, race: null, proto: PROTOCOL_VERSION } },
    from: SERVER,
  });
  first.get(welcome());
  first.get(lobby([]));
  check('the first socket: hello once the server\'s lobby came', first.controls().filter((c) => c.type === 'hello').length === 1);
  // The socket is lost while waiting for the grid, and opened again (RACE_RECONNECT_MS: half a second)
  first.readyState = 3;
  first.onclose?.();
  await wait(700);
  await tick();
  await tick();
  const second = FakeWebSocket.last!;
  check('the socket is opened again, back into the same race', second !== first && /\/races\/7\?/.test(second.url), second.url.replace(/token=[a-f0-9]*/, 'token=…'));
  second.get(welcome());
  // The server's lobby on the new socket: the same host as before, and this car not in it (it has no name there yet)
  second.get(lobby([]));
  const hellos = second.controls().filter((c) => c.type === 'hello');
  check('welcomed on the new socket: hello again, under the same name', hellos.length >= 1 && hellos[0].name === 'Tester', `${hellos.length} hello(s)`);
  check('…and its driver key again, for the results', second.controls().some((c) => c.type === 'identify'));
  m.leaveScheduledRace();

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll grid-missing checks passed');
  process.exit(0);
}

void main();
