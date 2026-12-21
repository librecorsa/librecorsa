/**
 * Rooms without WebRTC (the Discord Activity: Discord's frame has none; any browser without RTCPeerConnection): the
 * room server relays the whole room, cars and control messages, from the start. Nobody offers WebRTC and nobody
 * dials the public broker.
 *
 *   npx tsx src/lib/sim/server-only-room-test.ts
 *
 * Part 1 drives the room server (cloudflare/api/room.ts) alone: who reaches whom, the budgets, refusals, the host's
 * and a guest's leaving, and what one second of racing costs in Durable Object messages. Part 2 runs three real
 * MultiplayerSyncManagers on a Discord Activity page against that room server, in this process: a stand-in browser
 * WebSocket carries their sockets to it. RTCPeerConnection is there and throws if anyone builds one.
 *
 * Not run by CI (the verify suites are discovered from scripts/verify).
 */
import { FakeSocket, fakeState } from '../../../scripts/lib/fake-cloudflare';
import type { Env } from '../../../cloudflare/api/types';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

// The global the room server takes from the Workers runtime
Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
});
// The site's build: the API on the page's own origin
process.env.NEXT_PUBLIC_ONLINE_API = '/api';

/** RTCPeerConnection exists, as in Discord's desktop client's engine, but nothing may build one */
let rtcBuilt = 0;
class NoRtc {
  constructor() {
    rtcBuilt++;
    throw new Error('RTCPeerConnection used');
  }
}

const ICE = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }];
const env = {} as Env;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

async function main() {
  const { RoomServer } = await import('../../../cloudflare/api/room');
  const wire = await import('../net/wire');
  const { PROTOCOL_VERSION, encodeState, stateInfoJson, GUEST_RELAYED_CONTROL } = wire;
  const { SERVER_RELAY_INTERVAL_MS } = await import('../net/state-relay');
  const { decodeState, StateInfoMemory } = await import('../net/state-codec');
  const sync = await import('./multiplayer-sync');
  const { MultiplayerSyncManager, webRtcAvailable } = sync;

  console.log('-- Which pages link over WebRTC');
  (globalThis as Record<string, unknown>).RTCPeerConnection = NoRtc;
  check('a page with RTCPeerConnection, outside the Activity, links over WebRTC', webRtcAvailable());
  delete (globalThis as Record<string, unknown>).RTCPeerConnection;
  check('a page without RTCPeerConnection does not', !webRtcAvailable());

  console.log('\n-- The room server, a room without WebRTC');
  const TOKEN = 'aaaaaaaaaaaaaaaa';
  let t = 1_000_000;
  const ticks: (() => void)[] = [];
  let iceCalls = 0;
  const room = new RoomServer(fakeState(), env, async () => (iceCalls++, ICE), () => t, Math.random, (run) => void ticks.push(run));
  const host = new FakeSocket();
  await room.connect('host', TOKEN, host, 'private', PROTOCOL_VERSION, undefined, false, true);
  const hw = host.sent.find((m) => m.t === 'welcome');
  check(
    'a host without WebRTC: a room the server relays alone, cars through it from the start',
    hw?.serverOnly === true && hw.relay === 'server' && JSON.stringify(hw.iceServers) === '[]',
    JSON.stringify(hw),
  );
  check('no connection servers are fetched for it', iceCalls === 0, `${iceCalls}`);
  await room.webSocketMessage(host, JSON.stringify({ t: 'join', peerId: 'peer_host' }));

  const guest = async (n: number, opts: { noRtc?: boolean; watch?: boolean } = {}) => {
    const ws = new FakeSocket();
    await room.connect('guest', `guesttoken${n}abcdef`, ws, 'private', PROTOCOL_VERSION, undefined, opts.watch ?? false, opts.noRtc ?? true);
    const id = `peer_g${n}`;
    if (ws.closed === null) await room.webSocketMessage(ws, JSON.stringify({ t: 'join', peerId: id }));
    return { ws, id };
  };
  const g1 = await guest(1);
  const g2 = await guest(2, { noRtc: false });
  const g3 = await guest(3);
  const gw = (g: { ws: FakeSocket }) => g.ws.sent.find((m) => m.t === 'welcome');
  check('guests get in, told the room is relayed by the server, no connection servers', [g1, g2, g3].every((g) => gw(g)?.serverOnly === true && gw(g)?.relay === 'server' && JSON.stringify(gw(g)?.iceServers) === '[]'));
  check('a guest with WebRTC gets in too, on the same terms', gw(g2)?.serverOnly === true);
  const g3SocketId = gw(g3)?.id;
  check('still no connection servers fetched', iceCalls === 0, `${iceCalls}`);
  const fan = await guest(9, { watch: true, noRtc: false });
  check('a spectator is refused: no_watch', fan.ws.sent.at(-1)?.t === 'no_watch' && fan.ws.closed !== null);

  // Routing
  const all = [host, g1.ws, g2.ws, g3.ws];
  const clear = () => all.forEach((ws) => (ws.sent.length = 0));
  const ctlOf = (ws: FakeSocket) => ws.sent.filter((m) => m.ctl).map((m) => `${(m.ctl as { type: string }).type}:${m.from}${m.to ? `>${m.to}` : ''}`);
  const send = (ws: FakeSocket, from: string, ctl: unknown, to?: string) => room.webSocketMessage(ws, JSON.stringify(to ? { ctl, from, to } : { ctl, from }));
  const lobby = { hostId: 'peer_host', settings: { trackId: 'spielberg' }, players: [], race: null };
  clear();
  await send(host, 'peer_host', { type: 'lobby', lobby });
  check("the host's lobby reaches every guest", [g1, g2, g3].every((g) => ctlOf(g.ws).join() === 'lobby:peer_host'), ctlOf(g1.ws).join());
  clear();
  await send(host, 'peer_host', { type: 'refuse', reason: 'kicked' }, 'peer_g2');
  check("the host's message to one guest reaches that guest alone", ctlOf(g2.ws).join() === 'refuse:peer_host>peer_g2' && ctlOf(g1.ws).length === 0 && ctlOf(g3.ws).length === 0);
  clear();
  await send(g1.ws, 'peer_g1', { type: 'hello', proto: PROTOCOL_VERSION, name: 'A', code: 'AAA', color: '#112233' });
  check("a guest's hello reaches the host and the other guests", ctlOf(host).join() === 'hello:peer_g1' && ctlOf(g2.ws).join() === 'hello:peer_g1' && ctlOf(g3.ws).join() === 'hello:peer_g1' && ctlOf(g1.ws).length === 0);
  clear();
  await send(g1.ws, 'peer_g1', { type: 'ready', ready: true }, 'peer_g3');
  check("a guest's message to another guest: that guest, and the host (a sign of life)", ctlOf(g3.ws).join() === 'ready:peer_g1>peer_g3' && ctlOf(host).length === 1 && ctlOf(g2.ws).length === 0);
  clear();
  for (const ctl of [{ type: 'lobby', lobby }, { type: 'refuse', reason: 'kicked' }, { type: 'abort', id: 'race1' }, { type: 'refuse', reason: 'version' }]) await send(g1.ws, 'peer_g1', ctl);
  check('only the host hears what only a host may send (lobby, a kick, abort, refuse)', ctlOf(host).length === 4 && [g2, g3].every((g) => ctlOf(g.ws).length === 0), ctlOf(g2.ws).join());
  check('the guests may pass on hello, ready, ping and pong only', [...GUEST_RELAYED_CONTROL].sort().join() === 'hello,ping,pong,ready');
  clear();
  await send(g1.ws, 'peer_g2', { type: 'ping', t0: 1 });
  await send(g1.ws, 'peer_host', { type: 'lobby', lobby });
  await room.webSocketMessage(g1.ws, JSON.stringify({ ctl: { type: 'no_such_type' }, from: 'peer_g1' }));
  await room.webSocketMessage(g1.ws, JSON.stringify({ ctl: 'x', from: 'peer_g1' }));
  check('nobody speaks as another, and junk is dropped', all.every((ws) => ctlOf(ws).length === 0));
  clear();
  await room.webSocketMessage(g1.ws, JSON.stringify({ t: 'signal', data: { sdp: { type: 'offer', sdp: 'o' } } }));
  await room.webSocketMessage(host, JSON.stringify({ t: 'signal', to: gw(g1)?.id, data: { sdp: { type: 'answer', sdp: 'a' } } }));
  check('no WebRTC offers pass in such a room', all.every((ws) => !ws.sent.some((m) => m.t === 'signal')));

  // Budgets, within one second of the room server's clock
  clear();
  for (let i = 0; i < 100; i++) await send(g3.ws, 'peer_g3', { type: 'ready', ready: i % 2 === 0 });
  const guestPassed = ctlOf(host).length;
  t += 1000;
  for (let i = 0; i < 200; i++) await send(host, 'peer_host', { type: 'lobby', lobby });
  const hostPassed = ctlOf(g1.ws).filter((x) => x.startsWith('lobby:')).length;
  check("a guest's control messages are capped at 20 a second", guestPassed === 20, `${guestPassed} of 100`);
  check("the host's at 60 a second", hostPassed === 60, `${hostPassed} of 200`);
  t += 1000;
  clear();
  await send(g3.ws, 'peer_g3', { type: 'ready', ready: true });
  check('a new second, a new budget', ctlOf(host).length === 1);

  // One second of racing: what the Durable Object is sent and sends
  t += 1000;
  clear();
  ticks.length = 0;
  const carPacket = (id: string, k: number) =>
    ({
      peerId: id, driverCode: 'ABC', teamColorHex: '#112233', timestampMs: 1000 + k * 50, seq: k, pos: [k, 2, 3], quat: [0, 0, 0, 1],
      linVel: [10, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [100, 100, 100, 100], throttle: 1, brake: 0, trackS: 50 + k, speedKmh: 36,
    }) as unknown as Parameters<typeof encodeState>[0];
  const players = [
    { ws: host, id: 'peer_host' },
    { ws: g1.ws, id: 'peer_g1' },
    { ws: g2.ws, id: 'peer_g2' },
    { ws: g3.ws, id: 'peer_g3' },
  ];
  let incoming = 0;
  const STATES_PER_S = wire.RACE_SERVER_STATE_SEND_HZ;
  for (let k = 0; k < STATES_PER_S; k++) {
    t += 1000 / STATES_PER_S;
    for (const p of players) {
      await room.webSocketMessage(p.ws, encodeState(carPacket(p.id, k), k === 0 ? stateInfoJson(carPacket(p.id, k)) : undefined));
      incoming++;
    }
    while (ticks.length > 0) ticks.shift()!();
  }
  const bundles = players.map((p) => p.ws.binaryMessages);
  const cars = players.map((p) => p.ws.sent.filter((m) => m.binary).length);
  check(
    `racing: each player sends ${STATES_PER_S} states a second, gets ${STATES_PER_S} bundles back (one per ${SERVER_RELAY_INTERVAL_MS} ms tick)`,
    bundles.every((b) => b === STATES_PER_S) && cars.every((c) => c === STATES_PER_S * (players.length - 1)),
    `in ${incoming} · bundles out ${bundles.join('/')} · cars out ${cars.join('/')}`,
  );
  console.log(
    `      cost: ${incoming / players.length} incoming messages a second a player (billed 20:1; outgoing bundles are free), plus a clock ping every 5 s once synced`,
  );

  // Leaving: a state it sent just before goes nowhere after (to its host it would read as the guest back)
  clear();
  t += 1000 / STATES_PER_S;
  await room.webSocketMessage(g3.ws, encodeState(carPacket('peer_g3', STATES_PER_S)));
  await room.webSocketClose(g3.ws, 1001);
  while (ticks.length > 0) ticks.shift()!();
  const left = host.sent.find((m) => m.t === 'left');
  check('a guest leaves: the host is told, with its peer id', left?.id === g3SocketId && left?.peerId === 'peer_g3', JSON.stringify(left));
  check('and its last state, not yet passed on, is not passed on after', !host.sent.some((m) => m.binary && m.peerId === 'peer_g3'), `${host.sent.filter((m) => m.binary).length} cars`);
  clear();
  const hostAgain = new FakeSocket();
  await room.connect('host', TOKEN, hostAgain, 'private', PROTOCOL_VERSION, undefined, false, true);
  await room.webSocketClose(host, 4001);
  check('the host back on a new socket: nobody is told it left', ![g1, g2].some((g) => g.ws.sent.some((m) => m.t === 'host_left')));
  check("the host's room is still relayed alone", hostAgain.sent.find((m) => m.t === 'welcome')?.serverOnly === true);
  await room.webSocketClose(hostAgain, 1001);
  check("the host's socket closes: every guest is told", [g1, g2].every((g) => g.ws.sent.some((m) => m.t === 'host_left')));
  const late = await guest(4);
  check('a guest after that is told there is no host', late.ws.sent.at(-1)?.t === 'nohost');

  // A room linked over WebRTC: no way in without it
  {
    const direct = new RoomServer(fakeState(), env, async () => ICE, () => t, Math.random, 'inline');
    const dh = new FakeSocket();
    await direct.connect('host', TOKEN, dh, 'private', PROTOCOL_VERSION);
    check('a host with WebRTC: a direct room, as before', dh.last()?.t === 'welcome' && dh.last()?.serverOnly === undefined && dh.last()?.relay === 'direct');
    const dg = new FakeSocket();
    await direct.connect('guest', 'guesttoken7abcdef', dg, 'private', PROTOCOL_VERSION, undefined, false, true);
    check('a guest without WebRTC is refused there: needs_rtc', dg.last()?.t === 'needs_rtc' && dg.closed !== null);
    const ok = new FakeSocket();
    await direct.connect('guest', 'guesttoken8abcdef', ok, 'private', PROTOCOL_VERSION);
    check('a guest with WebRTC gets in, with the connection servers', ok.last()?.t === 'welcome' && JSON.stringify(ok.last()?.iceServers) === JSON.stringify(ICE));
    await direct.webSocketMessage(ok, JSON.stringify({ ctl: { type: 'lobby', lobby }, from: 'x' }));
    await direct.webSocketClose(dh, 1001);
    check('its host leaving tells nobody (WebRTC links tell them)', !ok.sent.some((m) => m.t === 'host_left'));
  }

  console.log('\n-- Three players in the Discord Activity');
  // The Activity's page: Discord's proxy host, framed by Discord's client, launched with its query
  const ACTIVITY = 'https://1574463884960600114.discordsays.com';
  const page = new URL(`${ACTIVITY}/play?frame_id=f1&instance_id=i-1234&platform=desktop&channel_id=1&guild_id=2`);
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 };
  };
  const g = globalThis as Record<string, unknown>;
  const fetched: string[] = [];
  Object.assign(g, {
    window: globalThis,
    self: globalThis,
    top: {},
    location: Object.assign(page, { ancestorOrigins: ['https://discord.com'] }),
    document: { referrer: 'https://discord.com/', visibilityState: 'visible', hidden: false, addEventListener() {}, removeEventListener() {} },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    sessionStorage: store(),
    localStorage: store(),
    RTCPeerConnection: NoRtc,
    fetch: async (url: string) => {
      fetched.push(String(url));
      // (accounts on, as on librecorsa.org: the Activity must keep them off itself)
      if (String(url).endsWith('/config')) return new Response(JSON.stringify({ rooms: true, relay: true, board: false, races: false, accounts: true, accountProviders: ['discord', 'google', 'steam'] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response('{}', { status: 404 });
    },
  });
  const { discordActivity, discordActivityRoom } = await import('../discord/activity');
  check('the page reads as the Activity', discordActivity().kind === 'activity');

  // No accounts in the Activity, though /api/config says they are on: the account side never starts, so nothing offers a
  // sign-in (the settings' Account tab, the lap card's note and the boards' button all follow its phase)
  const { accountActions, getAccountState } = await import('../account/account-store');
  accountActions.start();
  await sleep(300);
  check('the account side stays off in the Activity, with accounts on in /api/config', getAccountState().phase === 'off' && getAccountState().providers.length === 0, getAccountState().phase);
  check('and nothing asks the account routes', !fetched.some((u) => /\/api\/(account|auth)\b/.test(u)), fetched.join(' '));
  check('in it, nobody links over WebRTC, even with RTCPeerConnection there', !webRtcAvailable());

  // The browser's WebSocket, carried to the room server in this process
  const rooms = new Map<string, InstanceType<typeof RoomServer>>();
  const roomStates = new Map<string, ReturnType<typeof fakeState>>();
  const sockets: BrowserSocket[] = [];
  const opened: string[] = [];
  const traffic = { toServer: 0, binaryToServer: 0, binaryToGuests: 0 };
  /** The car states the hosts' sockets send, while it is set */
  let hostStates: ArrayBuffer[] | null = null;
  class ServerEnd extends FakeSocket {
    browser!: BrowserSocket;
    send(message: string | ArrayBuffer): void {
      super.send(message);
      const b = this.browser;
      setTimeout(() => b.deliver(message), 1);
    }
    close(code?: number): void {
      const was = this.closed;
      super.close(code);
      if (was === null) setTimeout(() => this.browser.closedByServer(code ?? 1000), 1);
    }
  }
  class BrowserSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    binaryType = 'blob';
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    server = new ServerEnd();
    room: InstanceType<typeof RoomServer> | null = null;
    role = '';
    /** Set: what comes in waits, as on a page whose main thread is busy (loading a circuit) */
    held: (string | ArrayBuffer)[] | null = null;
    constructor(public url: string) {
      opened.push(url);
      sockets.push(this);
      this.server.browser = this;
      const u = new URL(url);
      const m = /^\/api\/rooms\/([A-Z0-9]+)$/.exec(u.pathname);
      if (u.origin !== ACTIVITY.replace('https', 'wss') || !m) {
        setTimeout(() => {
          this.readyState = 3;
          this.onerror?.({});
          this.onclose?.({ code: 1006 });
        }, 1);
        return;
      }
      let r = rooms.get(m[1]);
      if (!r) {
        const st = fakeState();
        roomStates.set(m[1], st);
        rooms.set(m[1], (r = new RoomServer(st, env, async () => (iceCalls++, ICE))));
      }
      this.room = r;
      const q = u.searchParams;
      this.role = q.get('role') ?? '';
      const v = Number(q.get('v'));
      setTimeout(async () => {
        this.readyState = 1;
        this.onopen?.({});
        await r.connect(q.get('role') as 'host' | 'guest', q.get('token') ?? '', this.server, 'private', Number.isInteger(v) && v > 0 ? v : undefined, q.get('key') ?? undefined, q.get('watch') === '1', q.get('rtc') === '0');
      }, 1);
    }
    send(data: string | ArrayBuffer): void {
      if (this.readyState !== 1) throw new Error('not open');
      if (data === 'ping') {
        setTimeout(() => this.deliver('pong'), 1);
        return;
      }
      traffic.toServer++;
      if (typeof data !== 'string') {
        traffic.binaryToServer++;
        if (hostStates && this.role === 'host') hostStates.push(data);
      }
      void this.room!.webSocketMessage(this.server, data);
    }
    close(code = 1000): void {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      if (this.room && this.server.closed === null) {
        this.server.closing = true;
        void this.room.webSocketClose(this.server, code).then(() => (this.server.closing = false));
      }
      setTimeout(() => this.onclose?.({ code }), 1);
    }
    deliver(message: string | ArrayBuffer): void {
      if (this.held) {
        this.held.push(message);
        return;
      }
      if (this.readyState === 1 && this.role === 'guest' && typeof message !== 'string') traffic.binaryToGuests++;
      if (this.readyState === 1) this.onmessage?.({ data: message });
    }
    closedByServer(code: number): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }
  g.WebSocket = BrowserSocket;
  /**
   * The room's Durable Object sleeps and wakes: a new object on the same storage and the same open sockets (their
   * attachments kept), with nothing of the old one's memory, as the runtime brings it back for the next message
   */
  const hibernate = (roomCode: string) => {
    const old = rooms.get(roomCode)!;
    const fresh = new RoomServer(roomStates.get(roomCode)!, env, async () => (iceCalls++, ICE));
    rooms.set(roomCode, fresh);
    for (const s of sockets) if (s.room === old) s.room = fresh;
  };
  // Each player is another device: no same-browser channel between them (Node has one across the whole process), and
  // no tab storage shared between them (a guest's peer id and token are kept there): each keeps its own in memory
  delete g.BroadcastChannel;
  delete g.sessionStorage;

  const code = discordActivityRoom()!;
  const inLobby = (m: InstanceType<typeof MultiplayerSyncManager>, n: number) => (m.lobby?.players.length ?? 0) === n;
  const player = (name: string, c: string) => {
    const m = new MultiplayerSyncManager();
    // (test_pad: the one circuit this checkout has without the hosted content; a guest not having the room's circuit
    // is never ready)
    m.setIdentity({ name, code: c, color: '#112233' }, 'lc26', 'test_pad');
    return m;
  };
  type Manager = InstanceType<typeof MultiplayerSyncManager>;
  const drivePacket = (m: Manager) =>
    ({ peerId: m.localPeerId, driverCode: 'ABC', teamColorHex: '#112233', vehicle: 'lc26', trackId: 'test_pad', pos: [1, 2, 3], quat: [0, 0, 0, 1], linVel: [10, 0, 0], angVel: [0, 0, 0], steerAngle: 0.1, wheelRPMs: [100, 100, 100, 100], throttle: 1, brake: 0, trackS: 50, speedKmh: 36 }) as never;
  /**
   * What the players' sockets send the room server a second, the game's frame loop running (`update`, at about 60 fps)
   * in the menus (no car) or driving: control messages (text) and car states (binary). The runtime's own ping and pong
   * (every 30 s, answered without waking the object) aren't counted
   */
  async function measure(ms: number, players: Manager[], driving: boolean): Promise<{ text: number; states: number }> {
    const text0 = traffic.toServer - traffic.binaryToServer;
    const states0 = traffic.binaryToServer;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      for (const m of players) m.update(performance.now(), driving ? drivePacket(m) : null);
      await sleep(16);
    }
    const s = (performance.now() - t0) / 1000;
    return { text: (traffic.toServer - traffic.binaryToServer - text0) / s, states: (traffic.binaryToServer - states0) / s };
  }
  const rate = (r: { text: number; states: number }, n: number) => `${(r.text / n).toFixed(2)} control + ${(r.states / n).toFixed(1)} states a second a player`;
  const A = player('Ana', 'ANA');
  const B = player('Ben', 'BEN');
  const C = player('Cem', 'CEM');
  iceCalls = 0;
  if (process.env.DEBUG) for (const [n, m] of [['A', A], ['B', B], ['C', C]] as const) m.onStatusChange = (st) => console.log(`      ${n} ${st.mode} ${st.state}: ${st.statusText}`);
  A.joinOrHostRoom(code);
  // (its room server's welcome in: the room is open, relayed by the server alone)
  check('the first player finds no host, and hosts the room', await until(() => A.isHost && A.status.mode === 'room_host' && A.roomRelayedByServer && /is open/i.test(A.status.statusText)), `${A.status.mode} · ${A.status.statusText}`);
  // Every Activity launch hosts or joins its call's room: a player alone is a host with nobody in its room, and sends
  // its room server nothing, so the room's Durable Object sleeps (only the socket's own ping, answered by the runtime)
  const soloMenu = await measure(4000, [A], false);
  const soloDriving = await measure(3000, [A], true);
  console.log(`      cost, alone in the menus: ${rate(soloMenu, 1)}`);
  console.log(`      cost, alone and driving:  ${rate(soloDriving, 1)}`);
  check('alone in the menus, the host sends the room server nothing', soloMenu.text === 0 && soloMenu.states === 0, rate(soloMenu, 1));
  check('alone and driving, nothing either: no car states, no lobby, no clock', soloDriving.text === 0 && soloDriving.states === 0, rate(soloDriving, 1));
  check('and its room is still open, its status unchanged', A.isHost && A.status.mode === 'room_host' && /is open/i.test(A.status.statusText), A.status.statusText);

  // The room slept meanwhile. A guest comes while the host drives: its first state carries the car's slow fields (the
  // server forgot them, and the guest never had them), so the guest has the host's car at once
  hibernate(code);
  const E = player('Eda', 'EDA');
  hostStates = [];
  E.joinOrHostRoom(code);
  let eLobbyMs = -1;
  let eCarMs = -1;
  let eCar: ReturnType<Manager['update']>[number] | undefined;
  const eT0 = performance.now();
  while (performance.now() - eT0 < 5000 && eCarMs < 0) {
    A.update(performance.now(), drivePacket(A));
    const seen = E.update(performance.now(), null);
    if (eLobbyMs < 0 && inLobby(E, 2)) eLobbyMs = performance.now();
    eCar = seen.find((c) => c.peerId === A.localPeerId);
    if (eCar) eCarMs = performance.now();
    await sleep(16);
  }
  check('a guest joins the silent host: both in each lobby', inLobby(A, 2) && inLobby(E, 2), `${A.lobby?.players.length}/${E.lobby?.players.length}`);
  const firstHostState = hostStates[0];
  check("the host's first car state after the silence carries its slow fields", firstHostState !== undefined && decodeState(firstHostState, new StateInfoMemory()).ok, `${hostStates.length} sent`);
  check("the guest has the host's car, with its code, car and circuit", eCar !== undefined && eCar.driverCode === 'ABC' && eCar.vehicle === 'lc26' && eCar.trackId === 'test_pad', eCar ? `${eCar.driverCode} ${eCar.vehicle} ${eCar.trackId}` : 'none');
  check('within half a second of being in the lobby', eLobbyMs >= 0 && eCarMs >= 0 && eCarMs - eLobbyMs <= 500, `${Math.round(eCarMs - eLobbyMs)} ms`);
  hostStates = null;
  const withGuest = await measure(2000, [A, E], true);
  check('with a guest in the room the host sends its car again, about 20 a second', withGuest.states / 2 >= 15 && withGuest.states / 2 <= 22, rate(withGuest, 2));

  // The guest goes quiet without leaving (a phone loading a circuit): after 8 s the host counts it gone and goes silent
  // as well. The guest's next message (its clock ping, overdue by then) brings it back, and the host's car with it
  const eSocket = sockets.find((x) => x.role === 'guest' && x.readyState === 1)!;
  eSocket.held = [];
  const quietT0 = performance.now();
  while (performance.now() - quietT0 < 9000) {
    A.update(performance.now(), drivePacket(A));
    await sleep(16);
  }
  check('a guest silent for 8 s counts as gone in the host\'s lobby', inLobby(A, 1), `${A.lobby?.players.length}`);
  const quiet = await measure(1000, [A], true);
  check('and the host goes silent too', quiet.text === 0 && quiet.states === 0, rate(quiet, 1));
  hibernate(code);
  const opened0 = opened.length;
  // The page is free again: what waited comes in first (from before the host fell silent); only what comes after counts
  const waited = eSocket.held;
  eSocket.held = null;
  for (const m of waited) eSocket.deliver(m);
  hostStates = [];
  const binToE0 = traffic.binaryToGuests;
  const backT0 = performance.now();
  let backMs = -1;
  while (performance.now() - backT0 < 5000 && backMs < 0) {
    A.update(performance.now(), drivePacket(A));
    E.update(performance.now(), null);
    if (inLobby(A, 2) && hostStates.length > 0 && traffic.binaryToGuests > binToE0) backMs = performance.now() - backT0;
    await sleep(16);
  }
  check('the guest speaks again: back in the host\'s lobby, and the host\'s car reaches it again', backMs >= 0 && backMs <= 500, `${Math.round(backMs)} ms`);
  check("the host's first car state after this silence carries its slow fields too", hostStates[0] !== undefined && decodeState(hostStates[0], new StateInfoMemory()).ok);
  check('on the same socket: the guest never left or reconnected', E.status.mode === 'room_guest' && E.status.state === 'connected' && opened.length === opened0, `${E.status.mode} ${E.status.state} · ${opened.length - opened0} new sockets`);
  const eBack = E.update(performance.now(), null).find((c) => c.peerId === A.localPeerId);
  check("and the guest has the host's car, with its code, car and circuit", eBack !== undefined && eBack.driverCode === 'ABC' && eBack.vehicle === 'lc26' && eBack.trackId === 'test_pad', eBack ? `${eBack.driverCode} ${eBack.vehicle}` : 'none');
  hostStates = null;

  // The guest goes: the host is alone again, and goes silent again
  E.dispose();
  check('the guest gone, the host is alone again', await until(() => inLobby(A, 1) && A.status.connectedWebRtcPeers === 0), `${A.lobby?.players.length}`);
  const aloneAgain = await measure(2000, [A], true);
  check('and sends nothing again', aloneAgain.text === 0 && aloneAgain.states === 0, rate(aloneAgain, 1));
  B.joinOrHostRoom(code);
  await until(() => inLobby(B, 2));
  C.joinOrHostRoom(code);
  check('the others join it: all three in every lobby', await until(() => [A, B, C].every((m) => inLobby(m, 3))), [A, B, C].map((m) => m.lobby?.players.length ?? 0).join('/'));
  check("the guests' status says connected", await until(() => [B, C].every((m) => m.status.state === 'connected')), `${B.status.state}: ${B.status.statusText}`);
  check("the host's status counts its two guests", A.status.state === 'connected' && A.status.connectedWebRtcPeers === 2, `${A.status.state}: ${A.status.statusText}`);
  check('nobody built an RTCPeerConnection', rtcBuilt === 0, `${rtcBuilt}`);
  check('every socket went to the room server, with rtc=0; none to the public broker', opened.length >= 3 && opened.every((u) => u.startsWith(`${ACTIVITY.replace('https', 'wss')}/api/rooms/${code}?`) && u.includes('&rtc=0')), opened.join(' '));
  check('no connection servers were fetched', iceCalls === 0, `${iceCalls}`);

  const lobbyRate = await measure(4000, [A, B, C], false);
  console.log(`      cost, three in the lobby: ${rate(lobbyRate, 3)}`);
  check('three in the lobby: about one control message a second a player or less, no states', lobbyRate.text / 3 <= 1.5 && lobbyRate.states === 0, rate(lobbyRate, 3));

  B.setReady(true);
  const readyOf = (m: InstanceType<typeof MultiplayerSyncManager>, id: string) => m.lobby?.players.find((p) => p.peerId === id)?.ready === true;
  check("a guest's ready reaches the host's lobby and the other guest's", await until(() => readyOf(A, B.localPeerId) && readyOf(C, B.localPeerId)), JSON.stringify(A.lobby?.players.map((p) => [p.peerId, p.ready])));

  let started = 0;
  B.onRaceStart = () => void started++;
  C.onRaceStart = () => void started++;
  C.setReady(true);
  await until(() => readyOf(A, C.localPeerId));
  const start = A.startRace(500);
  check('the host starts the race: both guests get the start', start !== null && (await until(() => started === 2)), `${started}`);

  // (the game's frame clock, the managers' own: performance.now)
  const raceRate = await measure(3000, [A, B, C], true);
  console.log(`      cost, three racing:       ${rate(raceRate, 3)}`);
  check('racing, every car goes to the room server at about 20 a second', raceRate.states / 3 >= 15 && raceRate.states / 3 <= 22, rate(raceRate, 3));

  // The host takes a guest out
  let kicked = false;
  C.onKicked = () => void (kicked = true);
  A.kickPeer(C.localPeerId);
  check('a kick reaches the guest through the room server', await until(() => kicked));
  check('and the room counts one guest', await until(() => A.status.connectedWebRtcPeers === 1 && !(A.lobby?.players ?? []).some((p) => p.peerId === C.localPeerId)), `${A.status.connectedWebRtcPeers}`);

  // Another player joins, so two guests are left when the host goes (the usual case in a call)
  const D = player('Dan', 'DAN');
  D.joinOrHostRoom(code);
  check('another player joins: three in the lobby again', await until(() => [A, B, D].every((m) => inLobby(m, 3))), [A, B, D].map((m) => m.lobby?.players.length ?? 0).join('/'));

  // The host goes: its guests try again for the room, and after the retries one of them hosts it and the other joins
  A.dispose();
  check('the host gone: its guests say they are reconnecting', await until(() => [B, D].every((m) => /reconnect/i.test(m.status.statusText)), 3000), `${B.status.statusText} / ${D.status.statusText}`);
  const rehosted = () => {
    const [h, g] = B.isHost ? [B, D] : [D, B];
    return h.isHost && h.status.mode === 'room_host' && !g.isHost && g.status.mode === 'room_guest' && inLobby(h, 2) && inLobby(g, 2);
  };
  check('after the retries (about 19 s) one guest hosts the Activity room and the other is in it', await until(rehosted, 45_000), `${B.isHost ? 'B' : D.isHost ? 'D' : 'nobody'} hosts · ${B.status.statusText} / ${D.status.statusText}`);
  check('still no RTCPeerConnection, no broker', rtcBuilt === 0 && opened.every((u) => u.includes(`/api/rooms/${code}?`)), `${rtcBuilt}`);

  for (const m of [A, B, C, D, E]) m.dispose();

  // (last: it binds the game's words to their keys)
  const { boardWords } = await import('../net/board-words');
  const { bindText } = await import('../text');
  bindText((key) => `[${key}]`, () => 'en');
  check(
    'a taken driver name says only the driver key\'s way in the Activity',
    boardWords('This name is taken. Sign in to the account that holds it, import your driver key under Lap Times, or race under another name') === '[game.board.errors.nameTakenActivity]',
  );

  console.log(failures.length === 0 ? '\nAll passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
