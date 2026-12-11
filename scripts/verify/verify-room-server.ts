/**
 * Headless checks of the room server (cloudflare/api/room.ts): it pairs a room code's host with its guests, passes
 * their connection offers between them and nobody else, and says at once when a code has no host, is taken or full.
 * Also: the API's switches and origin rules (cloudflare/api/index.ts).
 *
 *   npx tsx scripts/verify/verify-room-server.ts
 *
 * The Durable Object's state and sockets are stood in for by plain objects.
 */
import { handleApi, onlineConfig } from '../../cloudflare/api/index';
import { HOST_ABSENCE_GRACE_MS, MAX_GUESTS, MAX_WATCHERS, RoomServer } from '../../cloudflare/api/room';
import { cleanIceServers, generateIceServers } from '../../cloudflare/api/turn';
import type { Env } from '../../cloudflare/api/types';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeSocket, fakeState } from '../lib/fake-cloudflare';
import { loadStreamerMode, MASKED_ROOM_CODE, maskRoomCode, maskRoomCodesInText, parseInviteRoomCode, saveStreamerMode, STREAMER_MODE_KEY } from '../../src/lib/net/invite-room';
import { classifyKey } from '../../src/lib/account/save-model';
import { DEFAULT_GRID_SLOTS, gridSlotsOf, maxCarsOn, roomSeatsOn } from '../../src/lib/net/grid-slots';
import { existsSync } from 'node:fs';
import { encodeBundles, encodeState, MAX_ROOM_AI, MAX_STATE_PACKETS_PER_S, PROTOCOL_VERSION, stateInfoJson } from '../../src/lib/net/wire';
import type { StatePacketFields } from '../../src/lib/net/state-codec';
import { MultiplayerSyncManager, ROOM_GRID_MS, ROOM_ROLLING_COUNTDOWN_MS, sanitizeIceServers, type RaceStartInfo } from '../../src/lib/sim/multiplayer-sync';
import { MultiplayerRace } from '../../src/lib/sim/race-session';
import { buildRaceGrid, sanitizeControl, sanitizeLobby, sanitizeLobbySettings, sanitizeStart, withLobbyDefaults } from '../../src/lib/net/wire';
import { vehicleModelSpec, vehicleModelsFor } from '../../src/lib/cars/vehicle-models';
import { CUSTOM_ROOM_CODE_RE, normalizeRoomCode, ROOM_KEY_RE, roomKeyFor } from '../../src/lib/net/room-key';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(66)} ${detail}`);
  if (!ok) failures.push(name);
};

// The two globals the room server takes from the Workers runtime
Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
});

const ICE = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }];
const env = {} as Env;

async function main() {
  const state = fakeState();
  const room = new RoomServer(state, env, async () => ICE);
  const TOKEN_A = 'aaaaaaaaaaaaaaaa';
  const TOKEN_B = 'bbbbbbbbbbbbbbbb';

  // A guest before any host
  const early = new FakeSocket();
  await room.connect('guest', '', early);
  check('a guest of a code nobody hosts is told so and closed', early.last()?.t === 'nohost' && early.closed !== null);

  // The host opens the room
  const host = new FakeSocket();
  await room.connect('host', TOKEN_A, host);
  check('the host is welcomed with the connection servers', host.last()?.t === 'welcome' && JSON.stringify(host.last()?.iceServers) === JSON.stringify(ICE));

  // Another device asks for the same code
  const thief = new FakeSocket();
  await room.connect('host', TOKEN_B, thief);
  check('another device asking for a code in use is told it is taken', thief.last()?.t === 'taken' && thief.closed !== null && host.closed === null);

  // Two guests
  const g1 = new FakeSocket();
  const g2 = new FakeSocket();
  await room.connect('guest', '', g1);
  await room.connect('guest', '', g2);
  const id1 = g1.last()?.id as string;
  const id2 = g2.last()?.id as string;
  check('guests are welcomed with their own ids', g1.last()?.t === 'welcome' && /^[a-f0-9]{12}$/.test(id1) && id1 !== id2);
  check('guests get the connection servers too', JSON.stringify(g1.last()?.iceServers) === JSON.stringify(ICE));

  // Offer, answer
  await room.webSocketMessage(g1, JSON.stringify({ t: 'signal', data: { sdp: { type: 'offer', sdp: 'o1' } } }));
  const offer = host.last();
  check("a guest's offer reaches the host under the guest's id", offer?.t === 'signal' && offer.from === id1 && JSON.stringify(offer.data) === '{"sdp":{"type":"offer","sdp":"o1"}}');
  check("a guest's offer reaches no other guest", g2.sent.length === 1);
  await room.webSocketMessage(host, JSON.stringify({ t: 'signal', to: id1, data: { sdp: { type: 'answer', sdp: 'a1' } } }));
  check("the host's answer reaches that guest only", g1.last()?.t === 'signal' && g1.last()?.from === undefined && g2.sent.length === 1);

  // A guest can't address anyone, or speak as the host
  const hostCount = host.sent.length;
  await room.webSocketMessage(g2, JSON.stringify({ t: 'signal', to: id1, from: id1, data: { candidate: {} } }));
  check("a guest's message goes to the host only, under its own id", g1.sent.length === 2 && host.sent.length === hostCount + 1 && host.last()?.from === id2);

  // Junk is dropped
  const before = host.sent.length;
  await room.webSocketMessage(g1, 'not json');
  await room.webSocketMessage(g1, JSON.stringify({ t: 'lobby', data: {} }));
  await room.webSocketMessage(g1, JSON.stringify({ t: 'signal', data: 'x' }));
  await room.webSocketMessage(g1, JSON.stringify({ t: 'signal', data: { sdp: 'x'.repeat(40000) } }));
  await room.webSocketMessage(host, JSON.stringify({ t: 'signal', to: 'nobody', data: {} }));
  check('malformed, unknown and oversized messages are dropped', host.sent.length === before && g1.sent.length === 2);

  // Flood
  for (let i = 0; i < 400; i++) await room.webSocketMessage(g2, JSON.stringify({ t: 'signal', data: { candidate: { i } } }));
  check('a flooding socket is cut off', host.sent.length - before <= 200, `${host.sent.length - before} passed of 400`);

  // A guest leaves
  await room.webSocketClose(g1, 1001);
  check('the host hears a guest leave', host.last()?.t === 'left' && host.last()?.id === id1);

  // The same host comes back on a new socket
  const hostAgain = new FakeSocket();
  await room.connect('host', TOKEN_A, hostAgain);
  check('the same host takes its room back; its old socket goes', hostAgain.last()?.t === 'welcome' && host.closed === 4001);
  await room.webSocketMessage(g2, JSON.stringify({ t: 'signal', data: { candidate: {} } }));

  // The host gone: the code is free for another device
  await room.webSocketClose(hostAgain, 1001);
  const next = new FakeSocket();
  await room.connect('host', TOKEN_B, next);
  check('a code whose host left can be hosted by another device', next.last()?.t === 'welcome');

  // A room with a password (room-key.ts): the host's key, and only guests with the same key get in
  {
    const KEY = await roomKeyFor('LEAGUE', 'hunter2');
    const OTHER = await roomKeyFor('LEAGUE', 'wrong');
    check('a room key is 64 hex digits, tied to the code and the password', KEY !== null && ROOM_KEY_RE.test(KEY) && KEY !== OTHER && KEY !== (await roomKeyFor('OTHER1', 'hunter2')));
    check('no password: no key', (await roomKeyFor('LEAGUE', '')) === null);
    check('a typed code is upper case letters and digits, six at most', normalizeRoomCode('le-ague 9x') === 'LEAGUE' && CUSTOM_ROOM_CODE_RE.test('GT3') && !CUSTOM_ROOM_CODE_RE.test('AB'));
    check(
      "the invite's LC- form is the same code, and the same key",
      normalizeRoomCode(' lc-gt3cup ') === 'GT3CUP' && normalizeRoomCode('RWA-ABC123') === 'ABC123' && normalizeRoomCode('LC-') === '' &&
        (await roomKeyFor('LC-LEAGUE', 'hunter2')) === KEY && (await roomKeyFor('league', 'hunter2')) === KEY
    );
    const locked = new RoomServer(fakeState(), env, async () => []);
    const lockedHost = new FakeSocket();
    await locked.connect('host', TOKEN_A, lockedHost, 'private', PROTOCOL_VERSION, KEY ?? undefined);
    // The host's game opens no room on a welcome without it (a room server from before passwords would let anyone in)
    check("the host's welcome says the room took its password", lockedHost.last()?.t === 'welcome' && lockedHost.last()?.locked === true);
    const none = new FakeSocket();
    await locked.connect('guest', '', none);
    check('a guest with no password is told the room has one, and closed', none.last()?.t === 'password' && none.last()?.wrong === false && none.closed !== null);
    const wrong = new FakeSocket();
    await locked.connect('guest', '', wrong, 'private', PROTOCOL_VERSION, OTHER ?? undefined);
    check('a wrong password is told so', wrong.last()?.t === 'password' && wrong.last()?.wrong === true && wrong.closed !== null);
    const right = new FakeSocket();
    await locked.connect('guest', '', right, 'private', PROTOCOL_VERSION, KEY ?? undefined);
    check('the right password gets in', right.last()?.t === 'welcome' && right.closed === null);
    // The host opens it again without a password: open to anyone
    const reopened = new FakeSocket();
    await locked.connect('host', TOKEN_A, reopened, 'private', PROTOCOL_VERSION);
    const anyone = new FakeSocket();
    await locked.connect('guest', '', anyone);
    check('a host back without a password opens the room to anyone', anyone.last()?.t === 'welcome' && reopened.sent.find((m) => m.t === 'welcome')?.locked === undefined);
  }

  // Full
  const full = fakeState();
  const fullRoom = new RoomServer(full, env, async () => []);
  await fullRoom.connect('host', TOKEN_A, new FakeSocket());
  const roomSeats = roomSeatsOn((await fullRoom.getRoomState()).settings.trackId);
  check('a hill climb\'s short grid doesn\'t shut a room (it races elsewhere), a race on it seats its grid', roomSeatsOn('goodwood') === roomSeatsOn(undefined) && maxCarsOn('goodwood') === 7);
  check('a private room races a grid that runs into a corner to its last slot (Chang 20; only scheduled races stop at 12)', roomSeatsOn('chang') === roomSeatsOn(undefined) && maxCarsOn('chang') === 20);
  check('a room takes 24 players (host + 23), or as many as its circuit\'s grid seats', MAX_GUESTS === 23 && roomSeats === Math.min(24, DEFAULT_GRID_SLOTS), String(roomSeats));
  const seatedGuests: FakeSocket[] = [];
  for (let i = 0; i < roomSeats - 1; i++) {
    const g = new FakeSocket();
    seatedGuests.push(g);
    await fullRoom.connect('guest', '', g);
  }
  const extra = new FakeSocket();
  await fullRoom.connect('guest', '', extra);
  check(`guest ${roomSeats} (car ${roomSeats + 1}) is told the room is full`, extra.last()?.t === 'full' && extra.closed !== null && seatedGuests.every((g) => g.closed === null));
  // Spectators: a seat of their own past a full grid, a few at most
  const watchers: FakeSocket[] = [];
  for (let i = 0; i < MAX_WATCHERS; i++) {
    const w = new FakeSocket();
    watchers.push(w);
    await fullRoom.connect('guest', '', w, 'private', PROTOCOL_VERSION, undefined, true);
  }
  check('spectators get in when the grid is full', watchers.every((w) => w.last()?.t === 'welcome' && w.closed === null));
  const fifth = new FakeSocket();
  await fullRoom.connect('guest', '', fifth, 'private', PROTOCOL_VERSION, undefined, true);
  check(`spectator ${MAX_WATCHERS + 1} is told the room is full`, fifth.last()?.t === 'full' && fifth.closed !== null);

  // The grid seats the servers know against the circuits' own track data, where this checkout has it
  {
    const index = JSON.parse(readFileSync(join(__dirname, '../../public/tracks/index.json'), 'utf8')) as { id: string }[];
    const wrong: string[] = [];
    let compared = 0;
    for (const t of index) {
      const file = join(__dirname, `../../public/tracks/${t.id}/track_data.json`);
      if (!existsSync(file)) continue;
      const slots = (JSON.parse(readFileSync(file, 'utf8')) as { spawnGrid?: unknown[] }).spawnGrid?.length ?? 0;
      compared++;
      if (slots !== gridSlotsOf(t.id)) wrong.push(`${t.id} ${slots} vs ${gridSlotsOf(t.id)}`);
    }
    check('grid seats: the list matches every circuit\'s track data in this checkout', wrong.length === 0, compared === 0 ? 'no track data in this checkout' : `${compared} compared ${wrong.join(', ')}`);
  }

  // A big room goes through the server: past 8 cars everyone is told, and the cars' states come back in bundles
  {
    const st = fakeState();
    const ticks: (() => void)[] = [];
    const big = new RoomServer(st, env, async () => [], Date.now, Math.random, (run) => ticks.push(run));
    const V = PROTOCOL_VERSION;
    const bh = new FakeSocket();
    await big.connect('host', TOKEN_A, bh, 'private', V);
    check('relay: a new room is direct, and its welcome says so', bh.last()?.t === 'welcome' && bh.last()?.relay === 'direct');
    await big.webSocketMessage(bh, JSON.stringify({ t: 'join', peerId: 'peer_host' }));
    const players: { ws: FakeSocket; id: string }[] = [{ ws: bh, id: 'peer_host' }];
    for (let i = 1; i < 8; i++) {
      const ws = new FakeSocket();
      await big.connect('guest', `guesttoken${i}abcdef`, ws, 'private', V);
      await big.webSocketMessage(ws, JSON.stringify({ t: 'join', peerId: `peer_g${i}` }));
      players.push({ ws, id: `peer_g${i}` });
    }
    const told = (ws: FakeSocket) => ws.sent.filter((m) => m.t === 'relay').map((m) => m.mode);
    check('relay: 8 players stay direct', players.every((p) => told(p.ws).length === 0));
    const ninth = new FakeSocket();
    await big.connect('guest', 'guesttoken9abcdef', ninth, 'private', V);
    await big.webSocketMessage(ninth, JSON.stringify({ t: 'join', peerId: 'peer_g9' }));
    players.push({ ws: ninth, id: 'peer_g9' });
    check('relay: the 9th player switches the room to the server, everyone told at once', players.slice(0, 8).every((p) => told(p.ws).join() === 'server') && ninth.sent.find((m) => m.t === 'welcome')?.relay === 'server', players.map((p) => told(p.ws).join('+')).join());
    for (const p of players) p.ws.sent.length = 0;
    const carPacket = (id: string, over: Record<string, unknown> = {}) => ({
      peerId: id, driverCode: 'ABC', teamColorHex: '#112233', timestampMs: 1000, pos: [1, 2, 3], quat: [0, 0, 0, 1], linVel: [10, 0, 0],
      angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [100, 100, 100, 100], throttle: 1, brake: 0, trackS: 50, speedKmh: 36, ...over,
    }) as unknown as StatePacketFields;
    const carState = (id: string, over: Record<string, unknown> = {}) => encodeState(carPacket(id, over), stateInfoJson(carPacket(id, over)));
    for (const p of players) await big.webSocketMessage(p.ws, carState(p.id));
    check('relay: nothing goes out before the tick, one tick due', players.every((p) => p.ws.binaryMessages === 0) && ticks.length === 1);
    ticks.shift()!();
    const carsOf = (ws: FakeSocket) => ws.sent.filter((m) => m.binary).map((m) => m.peerId as string);
    check('relay: each player gets ONE bundle with the 8 others\' cars, never its own', players.every((p) => p.ws.binaryMessages === 1 && carsOf(p.ws).length === 8 && !carsOf(p.ws).includes(p.id)), JSON.stringify(carsOf(players[1].ws)));
    for (const p of players) p.ws.sent.length = 0;
    // Who may send what: its own car (the host its AI cars too), nobody another's, nobody a bundle
    await big.webSocketMessage(players[1].ws, carState('peer_g2'));
    await big.webSocketMessage(players[1].ws, carState('bot_abc'));
    await big.webSocketMessage(players[2].ws, encodeBundles([carState('peer_g2')])[0]);
    await big.webSocketMessage(bh, carState('bot_abc'));
    await big.webSocketMessage(bh, carState('peer_host', { pos: [NaN, 0, 0] }));
    ticks.shift()?.();
    check('relay: a guest can\'t send another\'s car or an AI car, nor a bundle; the host sends its AI cars', carsOf(players[3].ws).join() === 'bot_abc', carsOf(players[3].ws).join());
    // The car rule: a class-locked room passes on no car it doesn't allow
    await big.webSocketMessage(bh, JSON.stringify({ t: 'settings', settings: { carClass: 'gt3' } }));
    for (const p of players) p.ws.sent.length = 0;
    await big.webSocketMessage(players[4].ws, carState('peer_g4', { vehicle: 'lc26' }));
    ticks.shift()?.();
    check('relay: a car the room\'s class doesn\'t allow is not passed on', players.every((p) => carsOf(p.ws).length === 0));
    await big.webSocketMessage(bh, JSON.stringify({ t: 'settings', settings: { carClass: 'any' } }));
    // Flood
    for (const p of players) p.ws.sent.length = 0;
    let passed = 0;
    for (let k = 0; k < 200; k++) {
      await big.webSocketMessage(players[5].ws, carState('peer_g5', { seq: k }));
      while (ticks.length > 0) ticks.shift()!();
      passed = carsOf(players[6].ws).length;
    }
    check('relay: a flooding player is cut to the per-second budget', passed <= MAX_STATE_PACKETS_PER_S, `${passed} of 200`);
    // Clock pings and pongs between players, through the server
    for (const p of players) p.ws.sent.length = 0;
    await big.webSocketMessage(players[1].ws, JSON.stringify({ ctl: { type: 'ping', t0: 5 }, from: 'peer_g1' }));
    await big.webSocketMessage(players[2].ws, JSON.stringify({ ctl: { type: 'pong', t0: 5, now: 9 }, from: 'peer_g2', to: 'peer_g1' }));
    await big.webSocketMessage(players[2].ws, JSON.stringify({ ctl: { type: 'pong', t0: 5, now: 9 }, from: 'peer_g3', to: 'peer_g1' }));
    await big.webSocketMessage(players[2].ws, JSON.stringify({ ctl: { type: 'lobby', lobby: {} }, from: 'peer_g2' }));
    const pings = (ws: FakeSocket) => ws.sent.filter((m) => m.ctl).map((m) => `${(m.ctl as { type: string }).type}:${m.from}`);
    check('relay: a ping goes to every other player, a pong to the one it answers', pings(bh).join() === 'ping:peer_g1' && pings(players[1].ws).join() === 'pong:peer_g2' && pings(players[3].ws).join() === 'ping:peer_g1', `${pings(bh)} / ${pings(players[1].ws)}`);
    check('relay: nobody pongs as another, and nothing but pings and pongs goes this way', !players.some((p) => pings(p.ws).some((x) => x.includes('peer_g3') || x.startsWith('lobby'))));
    // A spectator: no car to pass on and none passed to it (the host sends it the cars itself), the clock all the same
    const fan = new FakeSocket();
    await big.connect('guest', 'guesttokenfanabcdef', fan, 'private', V, undefined, true);
    await big.webSocketMessage(fan, JSON.stringify({ t: 'join', peerId: 'peer_fan' }));
    for (const p of players) p.ws.sent.length = 0;
    fan.sent.length = 0;
    await big.webSocketMessage(fan, carState('peer_fan'));
    for (const p of players) await big.webSocketMessage(p.ws, carState(p.id));
    while (ticks.length > 0) ticks.shift()!();
    check('relay: a spectator\'s socket is sent no cars and passes none on', fan.binaryMessages === 0 && !players.some((p) => carsOf(p.ws).includes('peer_fan')), `${fan.binaryMessages}`);
    await big.webSocketMessage(players[1].ws, JSON.stringify({ ctl: { type: 'ping', t0: 7 }, from: 'peer_g1' }));
    check('relay: a spectator hears the clock', pings(fan).join() === 'ping:peer_g1', pings(fan).join());
    check('relay: a spectator doesn\'t count as a car', players.every((p) => told(p.ws).length === 0));
    await big.webSocketClose(fan, 1000);
    // Kicked: off the road at once, and the room recounts
    for (const p of players) p.ws.sent.length = 0;
    await big.webSocketMessage(players[7].ws, carState('peer_g7'));
    await big.webSocketMessage(bh, JSON.stringify({ t: 'kick', peerId: 'peer_g7' }));
    ticks.shift()?.();
    check('relay: a kicked player\'s state not yet passed on is dropped', !players.some((p) => carsOf(p.ws).includes('peer_g7')));
    // Back to direct at 6 cars
    for (const p of players) p.ws.sent.length = 0;
    await big.webSocketClose(players[8].ws, 1000);
    check('relay: 8 cars after a leave stays on the server (no flapping)', players.slice(0, 7).every((p) => told(p.ws).length === 0));
    await big.webSocketClose(players[6].ws, 1000);
    await big.webSocketClose(players[5].ws, 1000);
    check('relay: down to 6 cars the room goes direct again', players.slice(0, 5).every((p) => told(p.ws).join() === 'direct'), players.map((p) => told(p.ws).join('+')).join());
    // An older game's room never goes through the server
    const st2 = fakeState();
    const old = new RoomServer(st2, env, async () => [], Date.now, Math.random, 'inline');
    const oh = new FakeSocket();
    await old.connect('host', TOKEN_A, oh, 'private');
    const guests: FakeSocket[] = [];
    for (let i = 0; i < 10; i++) {
      const g = new FakeSocket();
      guests.push(g);
      await old.connect('guest', '', g, 'private', V);
    }
    check('relay: an older game\'s host (no version said) keeps its room direct', guests.every((g) => g.sent.every((m) => m.t !== 'relay' && (m.t !== 'welcome' || m.relay === 'direct'))));
  }

  // A host with six AI cars (#328): the room takes the setting, counts them as cars, and lets the host send them all
  {
    const st = fakeState();
    const ticks: (() => void)[] = [];
    const room = new RoomServer(st, env, async () => [], Date.now, Math.random, (run) => ticks.push(run));
    const V = PROTOCOL_VERSION;
    const host = new FakeSocket();
    await room.connect('host', TOKEN_A, host, 'private', V);
    await room.webSocketMessage(host, JSON.stringify({ t: 'join', peerId: 'peer_host' }));
    const guest = new FakeSocket();
    await room.connect('guest', 'guesttoken1abcdef', guest, 'private', V);
    await room.webSocketMessage(guest, JSON.stringify({ t: 'join', peerId: 'peer_g1' }));
    const told = (ws: FakeSocket) => ws.sent.filter((m) => m.t === 'relay').map((m) => m.mode);
    await room.webSocketMessage(host, JSON.stringify({ t: 'settings', settings: { aiDrivers: 12 } }));
    check('AI cars: host, guest and the full six (8 cars) stay direct', told(guest).length === 0 && told(host).length === 0);
    const late = new FakeSocket();
    await room.connect('guest', 'guesttoken2abcdef', late, 'private', V);
    const welcome = late.sent.find((m) => m.t === 'welcome') as { settings?: { aiDrivers?: number } } | undefined;
    check('AI cars: the room keeps the setting, held to MAX_ROOM_AI', welcome?.settings?.aiDrivers === MAX_ROOM_AI && MAX_ROOM_AI === 6, JSON.stringify(welcome?.settings?.aiDrivers));
    await room.webSocketMessage(late, JSON.stringify({ t: 'join', peerId: 'peer_g2' }));
    check('AI cars: a third player (9 cars) takes the room to the server', told(guest).join() === 'server' && told(host).join() === 'server', told(guest).join());
    for (const p of [host, guest, late]) p.sent.length = 0;
    const carPacket = (id: string, seq: number) => ({
      peerId: id, driverCode: 'ABC', teamColorHex: '#112233', timestampMs: 1000 + seq, pos: [1, 2, 3], quat: [0, 0, 0, 1], linVel: [10, 0, 0],
      angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [100, 100, 100, 100], throttle: 1, brake: 0, trackS: 50, speedKmh: 36, seq,
    }) as unknown as StatePacketFields;
    const ids = ['peer_host', ...Array.from({ length: MAX_ROOM_AI }, (_, i) => `bot_${i + 1}`)];
    let sentByHost = 0;
    let got = 0;
    // A second of the host's sends at the direct rate, its own car and six AI cars at 60 Hz each (a server-relayed
    // room's host sends 20 Hz: well inside)
    for (let k = 0; k < 60; k++) {
      for (const id of ids) {
        await room.webSocketMessage(host, encodeState(carPacket(id, k), stateInfoJson(carPacket(id, k))));
        sentByHost++;
      }
      while (ticks.length > 0) ticks.shift()!();
    }
    got = guest.sent.filter((m) => m.binary).length;
    check('AI cars: a second of the host\'s seven cars at 60 Hz all get through (none cut as a flood)', got === sentByHost, `${got} of ${sentByHost}`);
    const toLate = late.sent.filter((m) => m.binary).map((m) => m.peerId as string);
    check('AI cars: the other guest gets every AI car in the bundles', ids.every((id) => toLate.includes(id)), [...new Set(toLate)].join());
  }

  // Connection servers
  const cleaned = cleanIceServers([
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
    { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'javascript:x'], username: 'u', credential: 'c' },
    { urls: 'http://evil.example' },
    'junk',
  ]);
  check('connection servers: only stun / turn URLs, none on port 53', cleaned.length === 2 && (cleaned[0].urls as string[]).length === 1 && (cleaned[1].urls as string[]).length === 1 && cleaned[1].username === 'u');
  check('no TURN key: no relay servers, and no request made', (await generateIceServers(env, async () => { throw new Error('called'); })).length === 0);
  const keyed = { TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't' } as Env;
  let asked = '';
  const got = await generateIceServers(keyed, (async (url: string, init: RequestInit) => {
    asked = `${url} ${(init.headers as Record<string, string>).Authorization}`;
    return new Response(JSON.stringify({ iceServers: ICE }), { status: 201 });
  }) as typeof fetch);
  check('with a TURN key the servers come from Cloudflare', got.length === 1 && asked.includes('/turn/keys/k/credentials/generate-ice-servers') && asked.endsWith('Bearer t'));
  check('TURN service down: players connect directly', (await generateIceServers(keyed, (async () => new Response('no', { status: 500 })) as typeof fetch)).length === 0);
  check('the game keeps only well-formed servers from a room', sanitizeIceServers([...ICE, { urls: 'ftp://x' }, null]).length === 1 && sanitizeIceServers('x').length === 0);

  // Switches and origins
  const rooms = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({ fetch: async () => new Response('room') }) };
  const live = { ONLINE_ROOMS: 'on', ROOMS: rooms } as unknown as Env;
  check('config: rooms on with the switch and the binding', onlineConfig(live).rooms && !onlineConfig(live).relay && !onlineConfig(live).board && !onlineConfig(live).races);
  check('config: the switch off turns rooms off', !onlineConfig({ ...live, ONLINE_ROOMS: 'off' }).rooms);
  check('config: relay needs the TURN key', onlineConfig({ ...live, ...keyed }).relay);
  const api = (path: string, e: Env, headers: Record<string, string> = {}) => {
    const url = new URL(`https://librecorsa.org${path}`);
    return handleApi(new Request(url, { headers }), e, url);
  };
  const cfg = await api('/api/config', live);
  check('GET /api/config answers the switches, never cached', cfg.status === 200 && cfg.headers.get('Cache-Control') === 'no-store' && (await cfg.json() as { rooms: boolean }).rooms === true);
  check('another site is refused', (await api('/api/config', live, { Origin: 'https://evil.example' })).status === 403);
  check('the site itself is allowed', (await api('/api/config', live, { Origin: 'https://librecorsa.org' })).status === 200);
  const dev = await api('/api/config', { ...live, DEV_ORIGINS: 'http://127.0.0.1:3000' }, { Origin: 'http://127.0.0.1:3000' });
  check('a development origin is allowed when listed', dev.status === 200 && dev.headers.get('Access-Control-Allow-Origin') === 'http://127.0.0.1:3000');
  const app = await api('/api/config', live, { Origin: 'librecorsa://app' });
  check('the App Store app is allowed', app.status === 200 && app.headers.get('Access-Control-Allow-Origin') === 'librecorsa://app');
  check('another app scheme is refused', (await api('/api/config', live, { Origin: 'librecorsa://evil' })).status === 403);
  check('rooms switched off: no room socket', (await api('/api/rooms/ABC123', { ...live, ONLINE_ROOMS: 'off' })).status === 404);
  check('a bad room code is refused', (await api('/api/rooms/a-b', live)).status === 400);
  check('a room code reaches its room', (await (await api('/api/rooms/abc123', live)).text()) === 'room');
  const limited = { ...live, ROOM_LIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
  check('too many room connections from one address are refused', (await api('/api/rooms/ABC123', limited)).status === 429);
  check('unknown paths are 404, never cached', (await api('/api/nope', live)).status === 404);

  // Backwards-compatible LobbySettings & RaceStartInfo sanitization
  {
    const legacyLobby = sanitizeLobby({
      hostId: 'peer_h',
      settings: { trackId: 'monza', laps: 4, collisions: 'on', carClass: 'gt3' },
      players: [{ peerId: 'peer_h', name: 'Host', code: 'HST', color: '#ffffff', ready: true, isHost: true }],
      race: null,
    });
    const defaulted = legacyLobby ? withLobbyDefaults(legacyLobby.settings) : null;
    check(
      'legacy lobby without new SP fields sanitizes with safe defaults',
      defaulted !== null &&
        defaulted.startType === 'standing' &&
        defaulted.manualStart === false &&
        defaulted.gridOrder === 'qualifying' &&
        defaulted.qualifyingMinutes === 0 &&
        defaulted.rules.preset === 'classic' &&
        defaulted.rules.damage === 'off',
    );
    const startBase = { id: 'r1', lightsStartHostMs: 0, holdMs: 0, laps: 3, trackId: 'spa', grid: ['p1'] };
    const fullSettings = sanitizeLobbySettings(
      {
        trackId: 'spa',
        laps: 8,
        collisions: 'ghost_lap1',
        carClass: 'f1',
        weather: 'dynamic',
        timeOfDay: 'night',
        timeScale: 15,
        startType: 'rolling',
        manualStart: true,
        gridOrder: 'reverse',
        rules: { preset: 'open_wheel', trackLimits: 'auto', penalties: false, damage: 'full' },
        qualifyingMinutes: 5,
      },
      'private',
    );
    check(
      'private room LobbySettings keeps weather, night, rolling, rules, and qualifying',
      fullSettings.weather === 'dynamic' &&
        fullSettings.timeOfDay === 'night' &&
        fullSettings.timeScale === 15 &&
        fullSettings.startType === 'rolling' &&
        fullSettings.manualStart === true &&
        fullSettings.gridOrder === 'reverse' &&
        fullSettings.rules?.preset === 'open_wheel' &&
        fullSettings.rules?.penalties === false &&
        fullSettings.rules?.damage === 'full' &&
        fullSettings.qualifyingMinutes === 5,
    );
    const classRules = (['f1', 'gt3', 'hypercar', 'proto', 'stock', 'classic', 'road', 'fs'] as const).every(
      (c) => sanitizeLobbySettings({ carClass: c }).carClass === c && sanitizeStart({ ...startBase, carClass: c })?.carClass === c,
    );
    check(
      'every registry class survives the lobby and start sanitizers; an unknown one is any',
      classRules && sanitizeLobbySettings({ carClass: 'kart' }).carClass === 'any' && sanitizeStart({ ...startBase, carClass: 'kart' })?.carClass === 'any',
    );
    const byClass = (['f1', 'gt3', 'hypercar', 'proto', 'stock', 'classic', 'road', 'fs'] as const).map((c) => vehicleModelsFor(c));
    check(
      'a class rule lets in that class only, and every model is in one class',
      byClass.every((ids, i) => ids.length > 0 && ids.every((id) => vehicleModelSpec(id).classId === (['f1', 'gt3', 'hypercar', 'proto', 'stock', 'classic', 'road', 'fs'] as const)[i])) &&
        byClass.flat().length === vehicleModelsFor('any').length,
    );
    const pubSettings = sanitizeLobbySettings({ ...fullSettings, qualifyingMinutes: 10 }, 'public');
    check('sanitizeLobbySettings forces qualifyingMinutes = 0 on public rooms', pubSettings.qualifyingMinutes === 0);
    const sanitizedStart = sanitizeStart({
      id: 'r99',
      lightsStartHostMs: 1000,
      holdMs: 0,
      laps: 5,
      collisions: 'on',
      carClass: 'any',
      trackId: 'spa',
      grid: ['p1', 'p2'],
      weather: 'light_rain',
      timeOfDay: 'night',
      timeScale: 5,
      startType: 'rolling',
      manualStart: false,
      gridOrder: 'qualifying',
      rules: { preset: 'endurance_sprint', trackLimits: 'off', penalties: true, damage: 'reduced' },
      qualifying: [
        { peer: 'p1', ms: 88_400 },
        { peer: 'p2', ms: null },
      ],
    });
    check(
      'sanitizeStart preserves new SP settings and qualifying rows',
      sanitizedStart !== null &&
        sanitizedStart.timeOfDay === 'night' &&
        sanitizedStart.startType === 'rolling' &&
        sanitizedStart.rules?.damage === 'reduced' &&
        sanitizedStart.qualifying?.length === 2 &&
        sanitizedStart.qualifying[0].ms === 88_400 &&
        sanitizedStart.qualifying[1].ms === null,
    );
  }

  // Public room: server-side qualifying rejection
  {
    let clockMs = 1_000_000;
    const pubState = fakeState();
    const pubRoom = new RoomServer(pubState, env, async () => ICE, () => clockMs);
    const pubHost = new FakeSocket();
    const pubGuest = new FakeSocket();
    await pubRoom.connect('host', TOKEN_A, pubHost, 'public');
    await pubRoom.connect('guest', '', pubGuest);
    await pubRoom.webSocketMessage(pubHost, JSON.stringify({ t: 'join', peerId: 'peer_pub_h' }));
    await pubRoom.webSocketMessage(pubGuest, JSON.stringify({ t: 'join', peerId: 'peer_pub_g' }));
    await pubRoom.webSocketMessage(pubHost, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 5, timeOfDay: 'night' } }));
    const errMsg = pubHost.sent.find((m) => m.t === 'error');
    const stAfter = await pubRoom.getRoomState();
    check(
      'public room rejects qualifyingMinutes > 0 and enforces qualifyingMinutes = 0',
      errMsg?.code === 'qualifying_private_only' && stAfter.settings.qualifyingMinutes === 0 && stAfter.settings.timeOfDay === 'night',
    );
    await pubRoom.webSocketMessage(pubHost, JSON.stringify({ t: 'start_qualifying' }));
    const stQualiTry = await pubRoom.getRoomState();
    check(
      'public room refuses start_qualifying and stays in lobby',
      pubHost.last()?.t === 'error' && pubHost.last()?.code === 'qualifying_private_only' && stQualiTry.phase === 'lobby',
    );
    await pubRoom.webSocketMessage(pubHost, JSON.stringify({ t: 'start_session' }));
    const stStart = await pubRoom.getRoomState();
    check('public room start_session skips qualifying and goes straight to racing', stStart.phase === 'racing' && pubState.alarmMs === null);
  }

  // Private room Qualifying: timer expiration via DO alarm + grid sorting (valid ascending, no-lap behind)
  {
    let clockMs = 2_000_000;
    const qState = fakeState();
    const qRoom = new RoomServer(qState, env, async () => ICE, () => clockMs);
    const h = new FakeSocket();
    const p1 = new FakeSocket();
    const p2 = new FakeSocket();
    const p3 = new FakeSocket();
    await qRoom.connect('host', TOKEN_A, h, 'private');
    await qRoom.connect('guest', '', p1);
    await qRoom.connect('guest', '', p2);
    await qRoom.connect('guest', '', p3);
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'join', peerId: 'peer_host' }));
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'join', peerId: 'peer_g1' }));
    await qRoom.webSocketMessage(p2, JSON.stringify({ t: 'join', peerId: 'peer_g2' }));
    await qRoom.webSocketMessage(p3, JSON.stringify({ t: 'join', peerId: 'peer_g3' }));

    // Guest cannot change settings or start qualifying
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 10, laps: 99 } }));
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'start_session' }));
    check('guest cannot modify room settings or start session', (await qRoom.getRoomState()).phase === 'lobby' && (await qRoom.getRoomState()).settings.laps === 5);

    // Host configures private room with 3 min qualifying + SP features and starts session
    await qRoom.webSocketMessage(
      h,
      JSON.stringify({
        t: 'settings',
        settings: {
          laps: 6,
          weather: 'light_rain',
          timeOfDay: 'night',
          timeScale: 5,
          startType: 'standing',
          manualStart: true,
          gridOrder: 'qualifying',
          rules: { preset: 'open_wheel', trackLimits: 'auto', penalties: true, damage: 'reduced' },
          qualifyingMinutes: 3,
        },
      }),
    );
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'start_session' }));
    const qRunning = await qRoom.getRoomState();
    const expectedEnd = clockMs + 3 * 60_000;
    check(
      'private room transitions to qualifying with qualifyingEndsAt and DO alarm',
      qRunning.phase === 'qualifying' &&
        qRunning.qualifyingEndsAt === expectedEnd &&
        qState.alarmMs === expectedEnd &&
        h.last()?.t === 'phase' &&
        h.last()?.phase === 'qualifying' &&
        p1.last()?.phase === 'qualifying',
    );

    const sessionId = qRunning.sessionId!;
    // Peers report valid bestLapMs via PeerRaceProgress and lap messages
    await qRoom.webSocketMessage(p2, JSON.stringify({ t: 'progress', race: { id: sessionId, dist: 4200, fin: null, best: 91_500 } }));
    await qRoom.webSocketMessage(p2, JSON.stringify({ t: 'progress', race: { id: sessionId, dist: 8400, fin: null, best: 89_200 } }));
    await qRoom.webSocketMessage(p2, JSON.stringify({ t: 'progress', race: { id: sessionId, dist: 12600, fin: null, best: 92_000 } })); // slower, ignored
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'progress', race: { id: sessionId, dist: 4200, fin: null, best: 90_100 } }));
    await qRoom.webSocketMessage(p3, JSON.stringify({ t: 'lap', sessionId, bestLapMs: 88_400 }));
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'progress', race: { id: sessionId, dist: 4200, fin: null, best: null } })); // no valid lap
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'lap', sessionId, bestLapMs: 500 })); // implausibly short, ignored
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'progress', race: { id: 'wrong_id', dist: 4200, fin: null, best: 70_000 } })); // wrong session, ignored

    // Timer expires -> DO alarm fires
    clockMs = expectedEnd;
    await qRoom.alarm();
    const raced = await qRoom.getRoomState();
    const phaseMsg = p3.last();
    check(
      'qualifying timer expiry sorts race grid by valid bestLapMs ascending, no-lap behind',
      raced.phase === 'racing' &&
        qState.alarmMs === null &&
        raced.grid.join(',') === 'peer_g3,peer_g2,peer_host,peer_g1' &&
        phaseMsg?.t === 'phase' &&
        phaseMsg?.phase === 'racing' &&
        (phaseMsg?.grid as string[]).join(',') === 'peer_g3,peer_g2,peer_host,peer_g1',
      raced.grid.join(','),
    );
    check(
      'qualifying keeps fastest valid lap per driver and null for no-lap driver',
      raced.qualifying.map((x) => `${x.peer}:${x.ms}`).join(',') === 'peer_g3:88400,peer_g2:89200,peer_host:90100,peer_g1:null',
      raced.qualifying.map((x) => `${x.peer}:${x.ms}`).join(','),
    );

    // Host early-start during qualifying
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'abort' }));
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 5 } }));
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'start_session' }));
    const q2 = await qRoom.getRoomState();
    await qRoom.webSocketMessage(p1, JSON.stringify({ t: 'lap', sessionId: q2.sessionId, bestLapMs: 87_000 }));
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'lap', sessionId: q2.sessionId, bestLapMs: 89_500 }));
    // Host clicks "Start Race" early (before timer expires)
    clockMs += 30_000;
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'start_race' }));
    const earlyRace = await qRoom.getRoomState();
    check(
      'host early Start Race during qualifying sorts grid by laps set so far and clears alarm',
      earlyRace.phase === 'racing' &&
        qState.alarmMs === null &&
        earlyRace.grid.join(',') === 'peer_g1,peer_host,peer_g2,peer_g3',
      earlyRace.grid.join(','),
    );

    // Direct race gridOrder = reverse (no qualifying)
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'abort' }));
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 0, gridOrder: 'reverse' } }));
    await qRoom.webSocketMessage(h, JSON.stringify({ t: 'start_session' }));
    const revRace = await qRoom.getRoomState();
    check(
      'direct race with gridOrder reverse reverses participant order',
      revRace.phase === 'racing' && revRace.grid.join(',') === 'peer_g3,peer_g2,peer_g1,peer_host',
      revRace.grid.join(','),
    );
  }

  // Security hardening: peerId ownership, 10s lap floor, connected-only activeParticipants, and host disconnect cleanup
  {
    let clockMs = 3_000_000;
    const sState = fakeState();
    const sRoom = new RoomServer(sState, env, async () => ICE, () => clockMs);
    const h = new FakeSocket();
    const victim = new FakeSocket();
    const impostor = new FakeSocket();
    await sRoom.connect('host', TOKEN_A, h, 'private');
    await sRoom.connect('guest', '', victim);
    await sRoom.connect('guest', '', impostor);
    const impostorConnId = impostor.last()?.id as string;

    await sRoom.webSocketMessage(h, JSON.stringify({ t: 'join', peerId: 'peer_h' }));
    await sRoom.webSocketMessage(victim, JSON.stringify({ t: 'join', peerId: 'peer_victim' }));

    // Guest cannot hijack an open socket's peerId or claim default "host"
    await sRoom.webSocketMessage(impostor, JSON.stringify({ t: 'join', peerId: 'peer_victim' }));
    const takenVictim = impostor.last();
    await sRoom.webSocketMessage(impostor, JSON.stringify({ t: 'join', peerId: 'peer_h' }));
    const takenHost = impostor.last();
    await sRoom.webSocketMessage(impostor, JSON.stringify({ t: 'join', peerId: 'host' }));
    const takenDefaultHost = impostor.last();
    check(
      'guest join cannot hijack an existing open socket peerId or default host id',
      takenVictim?.t === 'error' &&
        takenVictim?.code === 'peer_id_taken' &&
        takenHost?.code === 'peer_id_taken' &&
        takenDefaultHost?.code === 'peer_id_taken',
    );

    // Once bound, a socket cannot change its peerId mid-connection (idempotent re-send is ok)
    await sRoom.webSocketMessage(victim, JSON.stringify({ t: 'join', peerId: 'peer_victim' }));
    const sentAfterIdem = victim.sent.length;
    await sRoom.webSocketMessage(victim, JSON.stringify({ t: 'join', peerId: 'peer_renamed' }));
    check(
      'bound socket cannot switch peerId mid-connection',
      victim.sent.length === sentAfterIdem + 1 && victim.last()?.t === 'error' && victim.last()?.code === 'peer_id_locked',
    );

    // Start qualifying with host-supplied peers containing a bogus disconnected peer -> filtered to connected sockets only
    await sRoom.webSocketMessage(h, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 3 } }));
    await sRoom.webSocketMessage(
      h,
      JSON.stringify({ t: 'start_session', peers: ['peer_victim', 'ghost_offline_peer', 'peer_h'] }),
    );
    const qState = await sRoom.getRoomState();
    check(
      'activeParticipants filters host-supplied peers to connected sockets only',
      qState.participants.join(',') === 'peer_victim,peer_h' && !qState.participants.includes('ghost_offline_peer'),
      qState.participants.join(','),
    );

    // Impostor submits lap (still under its own connection id, NOT victim) and sub-10s laps are rejected
    const sid = qState.sessionId!;
    await sRoom.webSocketMessage(victim, JSON.stringify({ t: 'lap', sessionId: sid, bestLapMs: 85_000 }));
    await sRoom.webSocketMessage(impostor, JSON.stringify({ t: 'lap', sessionId: sid, bestLapMs: 60_000 }));
    await sRoom.webSocketMessage(victim, JSON.stringify({ t: 'lap', sessionId: sid, bestLapMs: 9_999 }));
    await sRoom.webSocketMessage(
      victim,
      JSON.stringify({ t: 'progress', race: { id: sid, dist: 2000, fin: null, best: 1_000 } }),
    );
    const afterLaps = await sRoom.getRoomState();
    check(
      'qualifying enforces >= 10s lap floor and isolates impostor laps from victim',
      afterLaps.qualifyingLaps['peer_victim'] === 85_000 && afterLaps.qualifyingLaps[impostorConnId] === 60_000,
      JSON.stringify(afterLaps.qualifyingLaps),
    );

    // Closing impostor does NOT evict victim; closing host removes host from participants
    await sRoom.webSocketClose(impostor, 1001);
    const afterImpostorClose = await sRoom.getRoomState();
    await sRoom.webSocketClose(h, 1001);
    const afterHostClose = await sRoom.getRoomState();
    check(
      'impostor disconnect leaves victim in participants, and host disconnect removes host',
      afterImpostorClose.participants.includes('peer_victim') &&
        !afterImpostorClose.participants.includes(impostorConnId) &&
        !afterHostClose.participants.includes('peer_h') &&
        afterHostClose.participants.includes('peer_victim'),
      `afterImpostor=${afterImpostorClose.participants.join(',')} afterHost=${afterHostClose.participants.join(',')}`,
    );

    // Regression (#11b): fresh host taking over a code evicts lingering guests from the prior room, and `lap` requires sessionId
    const hNew = new FakeSocket();
    await sRoom.connect('host', TOKEN_B, hNew, 'private');
    await sRoom.webSocketMessage(hNew, JSON.stringify({ t: 'join', peerId: 'peer_new_host' }));
    await sRoom.webSocketMessage(hNew, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 3 } }));
    await sRoom.webSocketMessage(hNew, JSON.stringify({ t: 'start_session' }));
    const newQ = await sRoom.getRoomState();
    // Missing sessionId on `lap` is rejected even from the active host
    await sRoom.webSocketMessage(hNew, JSON.stringify({ t: 'lap', bestLapMs: 75_000 }));
    const afterNoSid = await sRoom.getRoomState();
    check(
      'freshHost evicts prior room guests and `lap` requires matching sessionId',
      victim.closed === 4001 &&
        !newQ.participants.includes('peer_victim') &&
        afterNoSid.qualifyingLaps['peer_new_host'] === undefined,
      `victimClosed=${victim.closed}, parts=${newQ.participants.join(',')}`,
    );

    // Regression (#11c): same host reconnecting while old socket is still listed as `closing` does NOT hit peer_id_taken
    hNew.closing = true;
    const hReconnect = new FakeSocket();
    await sRoom.connect('host', TOKEN_B, hReconnect, 'private');
    await sRoom.webSocketMessage(hReconnect, JSON.stringify({ t: 'join', peerId: 'peer_new_host' }));
    check(
      'host reconnect demotes replaced closing socket before close so join succeeds without peer_id_taken',
      hNew.closed === 4001 && !hReconnect.sent.some((m) => m.t === 'error' && m.code === 'peer_id_taken'),
    );

    // Demoted closing host socket does not falsely block a new host (`taken`) or suppress `nohost` for guests
    await sRoom.webSocketClose(hReconnect, 1001);
    const lateGuest = new FakeSocket();
    await sRoom.connect('guest', '', lateGuest);
    const hThird = new FakeSocket();
    await sRoom.connect('host', TOKEN_A, hThird, 'private');
    check(
      'demoted closing host socket is ignored by taken and nohost checks',
      lateGuest.last()?.t === 'nohost' && hThird.last()?.t === 'welcome',
      `guest=${lateGuest.last()?.t}, host=${hThird.last()?.t}`,
    );

    // Regression (#7): wire sanitizers enforce the shared 10 s qualifying lap floor
    const badCtl = sanitizeControl({ type: 'quali_lap', id: 'q1', bestLapMs: 9_999 });
    const goodCtl = sanitizeControl({ type: 'quali_lap', id: 'q1', bestLapMs: 10_000 });
    const startWithShort = sanitizeStart({
      id: 'r100',
      lightsStartHostMs: 1000,
      holdMs: 0,
      laps: 3,
      collisions: 'on',
      carClass: 'any',
      trackId: 'spa',
      grid: ['p1', 'p2'],
      qualifying: [
        { peer: 'p1', ms: 5_000 },
        { peer: 'p2', ms: 85_000 },
      ],
    });
    check(
      'wire sanitizers share the 10 s qualifying lap floor (sub-floor becomes null in qualifying table)',
      badCtl === null &&
        goodCtl?.type === 'quali_lap' &&
        goodCtl.bestLapMs === 10_000 &&
        startWithShort?.qualifying?.length === 2 &&
        startWithShort.qualifying[0].ms === null &&
        startWithShort.qualifying[1].ms === 85_000,
    );

    // Same-token guest reconnect replaces its stale socket without triggering peer_id_taken, cleans up room state, and notifies host
    const gState = fakeState();
    const gRoom = new RoomServer(gState, env, async () => ICE, () => clockMs);
    const gh = new FakeSocket();
    const gOld = new FakeSocket();
    const gNew = new FakeSocket();
    const gThird = new FakeSocket();
    const GUEST_TOK = 'guesttok0123456789abcdef';
    await gRoom.connect('host', TOKEN_A, gh, 'private');
    await gRoom.connect('guest', GUEST_TOK, gOld);
    const gOldId = gOld.last()?.id as string;
    await gRoom.webSocketMessage(gOld, JSON.stringify({ t: 'join', peerId: 'peer_guest1' }));
    // Reconnect before gOld closes: host gets `left` for gOld, and gNew can rejoin with the same peerId cleanly
    await gRoom.connect('guest', GUEST_TOK, gNew);
    const gNewId = gNew.last()?.id as string;
    const afterReconnectBeforeJoin = await gRoom.getRoomState();
    const leftAfterFirstReplace = gh.sent.some((m) => m.t === 'left' && m.id === gOldId);
    await gRoom.webSocketMessage(gNew, JSON.stringify({ t: 'join', peerId: 'peer_guest1' }));
    const afterRejoinSamePeer = await gRoom.getRoomState();
    // Reconnect again and bind a different peerId: old peer_guest1 is gone and host receives `left` for gNewId
    await gRoom.connect('guest', GUEST_TOK, gThird);
    await gRoom.webSocketMessage(gThird, JSON.stringify({ t: 'join', peerId: 'peer_guest2' }));
    const afterRejoinDifferentPeer = await gRoom.getRoomState();
    const leftAfterSecondReplace = gh.sent.some((m) => m.t === 'left' && m.id === gNewId);
    check(
      'guest reconnecting with same token replaces stale socket, cleans participants, and notifies host',
      gOld.closed === 4001 &&
        gNew.closed === 4001 &&
        leftAfterFirstReplace &&
        leftAfterSecondReplace &&
        !afterReconnectBeforeJoin.participants.includes('peer_guest1') &&
        !afterReconnectBeforeJoin.participants.includes(gOldId) &&
        afterReconnectBeforeJoin.participants.includes(gNewId) &&
        afterRejoinSamePeer.participants.filter((p) => p === 'peer_guest1').length === 1 &&
        !afterRejoinDifferentPeer.participants.includes('peer_guest1') &&
        afterRejoinDifferentPeer.participants.includes('peer_guest2') &&
        !gNew.sent.some((m) => m.t === 'error' && m.code === 'peer_id_taken'),
      JSON.stringify({
        beforeJoin: afterReconnectBeforeJoin.participants,
        samePeer: afterRejoinSamePeer.participants,
        diffPeer: afterRejoinDifferentPeer.participants,
        leftFirst: leftAfterFirstReplace,
        leftSecond: leftAfterSecondReplace,
      }),
    );

    // buildRaceGrid reverse order reverses timed cars and keeps untimed cars at the back
    const revQuali = buildRaceGrid(['p1', 'p2', 'p3', 'p4'], {
      gridOrder: 'reverse',
      qualifyingTimes: { p1: 90_000, p2: 80_000, p3: null, p4: 85_000 },
    });
    check(
      'buildRaceGrid reverse honors qualifyingTimes with untimed cars at back',
      revQuali.join(',') === 'p1,p4,p2,p3',
      revQuali.join(','),
    );
  }

  // A room's start (issue #222): the host's Start gives a standing start 30 s on the grid, the grid phase the scheduled
  // races have; a rolling start keeps its short countdown; qualifying running out gives the grid phase too
  {
    let clockMs = 100_000;
    const host = new MultiplayerSyncManager({ clock: () => clockMs });
    host.hostLocal();
    const lead = (s: RaceStartInfo | null) => (s ? s.lightsStartHostMs - host.hostNowMs() : NaN);
    host.setLobbySettings({ startType: 'standing' });
    const standing = host.startRace();
    check("a room's standing start: everyone on the grid 30 s before the lights", ROOM_GRID_MS === 30_000 && lead(standing) === 30_000, `${lead(standing)} ms`);
    host.abortRace();
    host.setLobbySettings({ startType: 'rolling' });
    const rolling = host.startRace();
    check('a rolling start keeps its short countdown (its cars are placed rolling)', ROOM_ROLLING_COUNTDOWN_MS === 6_000 && lead(rolling) === 6_000, `${lead(rolling)} ms`);
    host.abortRace();
    host.setLobbySettings({ startType: 'standing', qualifyingMinutes: 3 });
    const session = host.startSession();
    check('with qualifying on, Start starts qualifying', host.activeQualifying !== null && session !== null && 'phase' in session);
    let fromQuali: RaceStartInfo | null = null;
    host.onRaceStart = (s) => (fromQuali = s);
    clockMs += 3 * 60_000;
    host.update(clockMs, null);
    const quali = fromQuali as RaceStartInfo | null;
    check('qualifying runs out: the grid phase starts there, 30 s to the lights', host.activeQualifying === null && lead(quali) === 30_000, `${lead(quali)} ms`);
    // A guest who comes in while the grid stands lines up behind it (the grid was made at the start)
    const late = new MultiplayerRace(quali ?? standing!, 4000, 'peer_late', { name: 'Late', code: 'LAT', color: '#00FF00' }, []);
    check('someone who joins during the grid phase gets the slot behind the grid', late.gridSlot === (quali ?? standing!).grid.length, `${late.gridSlot}`);
    const early = late.frame(late.start.lightsStartHostMs - 30_000);
    check('their race is on the grid until the lights, whatever is left of the 30 s', early.phase === 'countdown' && early.countdownS === 30);
  }

  // A room's start follows the class the host picks (#289): the GT3s and the prototypes roll, the rest stand. "Any car"
  // keeps the start as it is; once the host picks the start themselves, their pick stays; nothing else changes it
  {
    const room = () => {
      const h = new MultiplayerSyncManager({ clock: () => 100_000 });
      h.hostLocal();
      return h;
    };
    const st = (h: MultiplayerSyncManager) => h.lobby?.settings.startType;
    const h = room();
    check('a new room stands, its cars any car', st(h) === 'standing' && h.lobby?.settings.carClass === 'any');
    h.setLobbySettings({ laps: 8, gridOrder: 'random' });
    check('other settings leave the start alone', st(h) === 'standing');
    h.setLobbySettings({ carClass: 'gt3' });
    check('GT3 picked: the start rolls', st(h) === 'rolling');
    h.setLobbySettings({ carClass: 'f1' });
    check('F1 picked: the start stands', st(h) === 'standing');
    h.setLobbySettings({ carClass: 'proto' });
    check('prototypes picked: the start rolls', st(h) === 'rolling');
    h.setLobbySettings({ carClass: 'f1' });
    h.setLobbySettings({ carClass: 'hypercar' });
    check('Hypercars picked: the start rolls', st(h) === 'rolling');
    h.setLobbySettings({ carClass: 'any' });
    check('"Any car": the start stays as it was', st(h) === 'rolling');
    h.setLobbySettings({ carClass: 'classic' });
    const classic = st(h);
    h.setLobbySettings({ carClass: 'road' });
    check('classics and road cars stand', classic === 'standing' && st(h) === 'standing');
    const roadRace = h.startRace();
    h.abortRace();
    h.setLobbySettings({ carClass: 'gt3' });
    const gt3Race = h.startRace();
    h.abortRace();
    check("the race a room starts carries the start its class gave it", roadRace?.startType === 'standing' && gt3Race?.startType === 'rolling' && gt3Race.holdMs === 0);
    h.setLobbySettings({ startType: 'standing' });
    h.setLobbySettings({ carClass: 'proto' });
    check("the host's own pick stays: standing GT3, then prototypes, still standing", st(h) === 'standing');
    h.setLobbySettings({ carClass: 'f1' });
    h.setLobbySettings({ startType: 'rolling' });
    h.setLobbySettings({ carClass: 'road' });
    check('and a rolling pick stays rolling through a class that stands', st(h) === 'rolling');
    const both = room();
    both.setLobbySettings({ carClass: 'gt3', startType: 'standing' });
    check('a class and a start picked together: the start picked wins', st(both) === 'standing' && both.lobby?.settings.carClass === 'gt3');
    both.setLobbySettings({ carClass: 'proto' });
    check('and it counts as the host’s pick from then on', st(both) === 'standing');
    const same = room();
    same.setLobbySettings({ carClass: 'gt3' });
    same.setLobbySettings({ manualStart: true });
    same.setLobbySettings({ carClass: 'gt3' });
    check('picking the class it already has changes nothing', st(same) === 'rolling');
    same.setLobbySettings({ carClass: 'f1' });
    check("the launch setting is kept through a rolling class and back", st(same) === 'standing' && same.lobby?.settings.manualStart === true);
    // A lobby read by a guest, older build or not: the start the host's lobby says, absent as standing (LOBBY_DEFAULTS)
    const guestView = withLobbyDefaults(sanitizeLobbySettings(JSON.parse(JSON.stringify(same.lobby?.settings ?? {}))));
    check("a guest reads the host's start as sent", guestView.startType === 'standing' && withLobbyDefaults(sanitizeLobbySettings({ ...(h.lobby?.settings ?? {}) })).startType === 'rolling');
  }

  // The host takes a guest out (#251): told, closed, gone from the room, and kept out while the room lasts
  {
    const env = { BOARD_DB: undefined } as unknown as Env;
    const kState = fakeState();
    const kRoom = new RoomServer(kState, env, async () => [], () => 1_000_000);
    const kh = new FakeSocket();
    const bad = new FakeSocket();
    const good = new FakeSocket();
    const BAD_TOK = 'badtok0123456789abcdef00';
    await kRoom.connect('host', 'hosttok0123456789abcdef0', kh, 'private');
    await kRoom.webSocketMessage(kh, JSON.stringify({ t: 'join', peerId: 'peer_host' }));
    await kRoom.connect('guest', BAD_TOK, bad);
    const badId = bad.last()?.id as string;
    await kRoom.webSocketMessage(bad, JSON.stringify({ t: 'join', peerId: 'peer_bad' }));
    await kRoom.connect('guest', 'goodtok0123456789abcdef0', good);
    await kRoom.webSocketMessage(good, JSON.stringify({ t: 'join', peerId: 'peer_good' }));
    await kRoom.webSocketMessage(good, JSON.stringify({ t: 'kick', peerId: 'peer_bad' }));
    check('a guest can\u2019t kick anyone', bad.closed === null);
    await kRoom.webSocketMessage(kh, JSON.stringify({ t: 'kick', peerId: 'peer_host' }));
    check('the host can\u2019t kick itself', kh.closed === null);
    await kRoom.webSocketMessage(kh, JSON.stringify({ t: 'kick', peerId: 'peer_bad' }));
    const st = await kRoom.getRoomState();
    check('kick: the guest is told, closed, and gone from the room', bad.sent.some((m) => m.t === 'kicked') && bad.closed === 4003 && !st.participants.includes('peer_bad') && st.participants.includes('peer_good'));
    check('kick: the host hears the guest left', kh.sent.some((m) => m.t === 'left' && m.id === badId));
    const back = new FakeSocket();
    await kRoom.connect('guest', BAD_TOK, back);
    check('kick: the same guest coming back is turned away', back.last()?.t === 'kicked' && back.closed !== null);
    const other = new FakeSocket();
    await kRoom.connect('guest', 'newtok0123456789abcdef00', other);
    check('kick: someone else still gets in', other.closed === null && other.last()?.t !== 'kicked');
    // A guest whose socket dropped (between networks) when the host kicks it is barred all the same
    const DROP_TOK = 'droptok0123456789abcdef0';
    const drop = new FakeSocket();
    await kRoom.connect('guest', DROP_TOK, drop);
    await kRoom.webSocketMessage(drop, JSON.stringify({ t: 'join', peerId: 'peer_drop' }));
    drop.closing = true;
    drop.closed = 1006;
    await kRoom.webSocketClose(drop, 1006);
    drop.closing = false;
    await kRoom.webSocketMessage(kh, JSON.stringify({ t: 'kick', peerId: 'peer_drop' }));
    const dropBack = new FakeSocket();
    await kRoom.connect('guest', DROP_TOK, dropBack);
    check('kick: a guest kicked while its socket was down is turned away when it comes back', dropBack.last()?.t === 'kicked' && dropBack.closed !== null);
    const kh2 = new FakeSocket();
    await kRoom.connect('host', 'otherhost0123456789abcde', kh2, 'private');
    const again = new FakeSocket();
    check('a new host\u2019s room on the code starts with nobody barred', kh2.closed !== null || (await (async () => { await kRoom.connect('guest', BAD_TOK, again); return again.last()?.t !== 'kicked'; })()));
  }

  // Streamer mode (invite-room.ts): the code masked wherever a line names it, the choice kept on the device under its
  // `lc.` key (a device key, as Settings lists it), the address bar's `?room=` dropped
  {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    check('streamer: off until chosen', !loadStreamerMode(storage));
    saveStreamerMode(true, storage);
    check('streamer: kept under lc.streamerMode, a device key', loadStreamerMode(storage) && kept.get('lc.streamerMode') === '1' && STREAMER_MODE_KEY === 'lc.streamerMode' && classifyKey(STREAMER_MODE_KEY) === 'device');
    check('streamer: the room code shows as dots', maskRoomCode('K7Q2XD', true) === MASKED_ROOM_CODE && maskRoomCode('K7Q2XD', false) === 'K7Q2XD');
    check(
      'streamer: connection lines lose the code, with or without LC- (a word that spells it stays)',
      maskRoomCodesInText('Joining room K7Q2XD… (lc-K7Q2XD)', ['K7Q2XD'], true) === `Joining room ${MASKED_ROOM_CODE}… (${MASKED_ROOM_CODE})` &&
        maskRoomCodesInText("Couldn't find room ABC12.", ['', null, 'lc-abc12'], true) === `Couldn't find room ${MASKED_ROOM_CODE}.` &&
        maskRoomCodesInText('Room K7Q2XD is full.', ['K7Q2XD'], false) === 'Room K7Q2XD is full.' &&
        maskRoomCodesInText('Room ROOM is open', ['ROOM'], true) === `Room ${MASKED_ROOM_CODE} is open`,
    );
    check('streamer: an invite link\'s code reads with or without its prefix', parseInviteRoomCode('LC-k7q2xd') === 'K7Q2XD' && parseInviteRoomCode('rwa-abc') === 'ABC' && parseInviteRoomCode('ab') === null);
    const history: string[] = [];
    const g = globalThis as unknown as Record<string, unknown>;
    const had = { window: g.window, localStorage: g.localStorage };
    g.window = { location: { href: 'https://librecorsa.org/play?room=LC-K7Q2XD&track=chang#x' }, history: { state: null, replaceState: (_: unknown, __: string, url: string) => history.push(url) } };
    g.localStorage = storage;
    saveStreamerMode(false);
    check('streamer: switching it off leaves the address alone', history.length === 0);
    saveStreamerMode(true);
    check('streamer: switching it on takes ?room= out of the address bar at once, the rest kept', history.join() === '/play?track=chang#x', history.join());
    g.window = had.window;
    g.localStorage = had.localStorage;
  }

  // Lifecycle & alarm reaper regressions: webSocketError parity/idempotency, relay drop/clear, flush cancellation,
  // empty room qualifying cancellation, and host-absence grace window
  {
    let clockMs = 2_000_000;
    const ticks: (() => void)[] = [];
    const lState = fakeState();
    const lRoom = new RoomServer(lState, env, async () => ICE, () => clockMs, Math.random, (run) => ticks.push(run));
    const lh = new FakeSocket();
    const lg = new FakeSocket();
    await lRoom.connect('host', TOKEN_A, lh, 'private', PROTOCOL_VERSION);
    await lRoom.webSocketMessage(lh, JSON.stringify({ t: 'join', peerId: 'peer_lh' }));
    // Push room into server relay mode by adding AI drivers past DIRECT_MAX_CARS
    await lRoom.webSocketMessage(lh, JSON.stringify({ t: 'settings', settings: { aiDrivers: 8, qualifyingMinutes: 3 } }));
    await lRoom.connect('guest', 'guesttok0123456789abcdef', lg);
    const lgId = lg.last()?.id as string;
    await lRoom.webSocketMessage(lg, JSON.stringify({ t: 'join', peerId: 'peer_lg' }));

    // Queue a binary car state from guest, then trigger webSocketError followed by webSocketClose
    const pkt = {
      peerId: 'peer_lg',
      driverCode: 'GST',
      teamColorHex: '#00ff00',
      timestampMs: clockMs,
      sendDelayMs: 0,
      seq: 1,
      pos: [10, 1, 20],
      quat: [0, 0, 0, 1],
      linVel: [20, 0, 0],
      angVel: [0, 0, 0],
      steerAngle: 0,
      wheelRPMs: [800, 800, 800, 800],
      throttle: 1,
      brake: 0,
      trackS: 100,
      speedKmh: 72,
      name: 'Guest',
    } as unknown as StatePacketFields;
    await lRoom.webSocketMessage(lg, encodeState(pkt, stateInfoJson(pkt)));
    const leftBefore = lh.sent.filter((m) => m.t === 'left' && m.id === lgId).length;
    const binBefore = lh.binaryMessages;
    lg.closing = true;
    await lRoom.webSocketError(lg);
    await lRoom.webSocketClose(lg, 1006);
    lg.closing = false;
    // Drain scheduled flush ticks: dropped guest state must NOT be delivered to host
    while (ticks.length > 0) ticks.shift()!();
    const leftAfter = lh.sent.filter((m) => m.t === 'left' && m.id === lgId).length;
    const afterErrState = await lRoom.getRoomState();
    check(
      'RoomServer.webSocketError cleans participants, drops relay state, notifies host once even if webSocketClose also fires',
      lg.closed === 1011 &&
        !afterErrState.participants.includes('peer_lg') &&
        leftAfter === leftBefore + 1 &&
        lh.binaryMessages === binBefore,
      `closed=${lg.closed} leftDelta=${leftAfter - leftBefore} binDelta=${lh.binaryMessages - binBefore}`,
    );

    // Host-absence grace window: reconnect before deadline cancels teardown and restores qualifying alarm
    const lg2 = new FakeSocket();
    await lRoom.connect('guest', 'guesttok9999999999abcdef', lg2);
    await lRoom.webSocketMessage(lg2, JSON.stringify({ t: 'join', peerId: 'peer_lg2' }));
    await lRoom.webSocketMessage(lh, JSON.stringify({ t: 'start_qualifying' }));
    const qualiEnd = (await lRoom.getRoomState()).qualifyingEndsAt!;
    lh.closing = true;
    await lRoom.webSocketClose(lh, 1006);
    lh.closing = false;
    const graceAlarm = lState.alarmMs;
    check(
      'RoomServer schedules host-absence grace alarm when host disconnects',
      graceAlarm === clockMs + HOST_ABSENCE_GRACE_MS && lg2.closed === null,
      `alarm=${graceAlarm} expected=${clockMs + HOST_ABSENCE_GRACE_MS}`,
    );
    // Same host reconnects before grace deadline -> cancels teardown alarm and restores qualifying alarm
    clockMs += HOST_ABSENCE_GRACE_MS / 2;
    const lhBack = new FakeSocket();
    await lRoom.connect('host', TOKEN_A, lhBack, 'private', PROTOCOL_VERSION);
    await lRoom.webSocketMessage(lhBack, JSON.stringify({ t: 'join', peerId: 'peer_lh' }));
    check(
      'RoomServer cancels teardown alarm and restores qualifying alarm when same host reconnects within grace window',
      lState.alarmMs === qualiEnd && lg2.closed === null && lState.store.get('teardownAt') === undefined,
      `alarm=${lState.alarmMs} qualiEnd=${qualiEnd}`,
    );

    // Host leaves again and does NOT return: alarm evicts lingering guest, cancels flush timers, clears relay & storage
    const hostPkt = { ...pkt, peerId: 'peer_lh' } as unknown as StatePacketFields;
    await lRoom.webSocketMessage(lhBack, encodeState(hostPkt, stateInfoJson(hostPkt)));
    const binBeforeTeardown = lg2.binaryMessages;
    lhBack.closing = true;
    await lRoom.webSocketClose(lhBack, 1001);
    lhBack.closing = false;
    // Firing alarm before grace deadline must NOT transition hostless room to racing
    clockMs += HOST_ABSENCE_GRACE_MS - 1_000;
    await lRoom.alarm();
    const midState = await lRoom.getRoomState();
    check(
      'RoomServer alarm never transitions a hostless room to racing before grace deadline',
      midState.phase === 'qualifying' && lg2.closed === null && lState.store.size > 0,
      `phase=${midState.phase}`,
    );
    // Advance past grace deadline -> alarm evicts lingering guest, cancels pending flush timer, and deletes storage
    clockMs += 1_000;
    await lRoom.alarm();
    while (ticks.length > 0) ticks.shift()!();
    // Late webSocketClose on evicted guest must not re-schedule an alarm or re-create storage
    await lRoom.webSocketClose(lg2, 1000);
    check(
      'RoomServer alarm evicts lingering guests, cancels flush timers, and deletes storage after grace window',
      lg2.closed === 4001 && lg2.binaryMessages === binBeforeTeardown && lState.store.size === 0 && lState.alarmMs === null,
      `guestClosed=${lg2.closed} storeSize=${lState.store.size} alarm=${lState.alarmMs}`,
    );

    // Empty room cancels qualifying alarm and clears relay/storage after grace window
    const eState = fakeState();
    const eTicks: (() => void)[] = [];
    const eRoom = new RoomServer(eState, env, async () => ICE, () => clockMs, Math.random, (run) => eTicks.push(run));
    const eh = new FakeSocket();
    await eRoom.connect('host', TOKEN_A, eh, 'private', PROTOCOL_VERSION);
    await eRoom.webSocketMessage(eh, JSON.stringify({ t: 'join', peerId: 'peer_eh' }));
    await eRoom.webSocketMessage(eh, JSON.stringify({ t: 'settings', settings: { qualifyingMinutes: 1, aiDrivers: 8 } }));
    await eRoom.webSocketMessage(eh, JSON.stringify({ t: 'start_qualifying' }));
    await eRoom.webSocketMessage(eh, encodeState({ ...pkt, peerId: 'peer_eh' } as unknown as StatePacketFields, stateInfoJson({ ...pkt, peerId: 'peer_eh' } as unknown as StatePacketFields)));
    // Host leaves so 0 active sockets remain
    eh.closing = true;
    await eRoom.webSocketClose(eh, 1000);
    eh.closing = false;
    const pendingBefore = eTicks.length;
    clockMs += HOST_ABSENCE_GRACE_MS;
    await eRoom.alarm();
    while (eTicks.length > 0) eTicks.shift()!();
    check(
      'RoomServer empty room cancels qualifying alarm, stops flush timers, and deletes all storage',
      pendingBefore >= 1 && eState.store.size === 0 && eState.alarmMs === null,
      `pendingBefore=${pendingBefore} storeSize=${eState.store.size} alarm=${eState.alarmMs}`,
    );
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll room server checks passed');
}

void main();
