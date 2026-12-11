/**
 * Headless checks that a multiplayer guest can't take over a room or another player's car, and that bad state packets
 * never reach the game.
 *
 *   npx tsx scripts/verify/verify-multiplayer-security.ts
 *
 * The WebRTC channels are stood in for by plain objects; the manager's channel handlers are driven directly.
 */
import { MultiplayerSyncManager, sanitizePacket, type LobbyState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import {
  decodeBundle,
  decodeState,
  encodeBundles,
  encodeState,
  isBundle,
  MAX_BUNDLE_BYTES,
  MAX_STATE_PACKETS_PER_S,
  PROTOCOL_VERSION,
  sanitizeLobby,
  StateInfoMemory,
  stateInfoJson,
  statePacketsOf,
} from '../../src/lib/net/wire';
import type { StatePacketFields } from '../../src/lib/net/state-codec';
import { carPhysicsVersion } from '../../src/lib/sim/lap-types';

/** What this build says in its hello and lobby: its protocol version and physics revision */
const VERSIONS = { proto: PROTOCOL_VERSION, sim: carPhysicsVersion('lc26') };

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

interface FakeChannel {
  label: string;
  readyState: 'open';
  sent: (string | ArrayBuffer)[];
  send(s: string | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
const channel = (label: string): FakeChannel => ({
  label,
  readyState: 'open',
  sent: [],
  send(s) {
    this.sent.push(s);
  },
  close() {},
  onopen: null,
  onclose: null,
  onmessage: null,
});

interface Entry {
  remoteId: string;
  pc: { close(): void; onconnectionstatechange: null };
  dc: FakeChannel;
  ctl: FakeChannel;
  gamePeerId?: string;
}

/** The manager's private surface the transports use */
interface Internals {
  rtcPeers: Map<string, Entry>;
  peers: Map<string, unknown>;
  members: Map<string, { name: string }>;
  hostId: string | null;
  bindControlChannel(entry: Entry, ctl: FakeChannel): void;
  bindDataChannel(remoteId: string, dc: FakeChannel): void;
  becomeGuest(): void;
}
const internals = (m: MultiplayerSyncManager) => m as unknown as Internals;

function connect(m: MultiplayerSyncManager, remoteId: string): Entry {
  const entry: Entry = {
    remoteId,
    pc: { close() {}, onconnectionstatechange: null },
    dc: channel('f1-telemetry'),
    ctl: channel('f1-control'),
  };
  const i = internals(m);
  i.rtcPeers.set(remoteId, entry);
  i.bindDataChannel(remoteId, entry.dc);
  i.bindControlChannel(entry, entry.ctl);
  return entry;
}
const sendCtl = (entry: Entry, from: string, ctl: unknown, to?: string) =>
  entry.ctl.onmessage?.({ data: JSON.stringify(to ? { ctl, from, to } : { ctl, from }) });
/** A car state as the game sends it: binary, with its slow fields */
const sendState = (entry: Entry, pkt: Record<string, unknown>) =>
  entry.dc.onmessage?.({ data: encodeState(pkt as unknown as StatePacketFields, stateInfoJson(pkt as unknown as StatePacketFields)) });
/** A state a guest was sent (the first of its bundle), decoded as the game would (null: not a car state) */
const stateSent = (data: string | ArrayBuffer | undefined) => {
  if (!(data instanceof ArrayBuffer)) return null;
  const first = statePacketsOf(data)[0];
  const d = first ? decodeState(first, new StateInfoMemory()) : null;
  return d?.ok ? d.packet : null;
};
/** Every car state a guest was sent, bundles opened */
const statesSent = (sent: (string | ArrayBuffer)[]) =>
  sent.flatMap((m) => (m instanceof ArrayBuffer ? statePacketsOf(m) : [])).map((b) => {
    const memory = new StateInfoMemory();
    const d = decodeState(b, memory);
    return d.ok ? d.packet : null;
  });
/** Runs the host's next frame, so its relay sends the tick's bundles (`update` is what the game calls every frame) */
let frameMs = performance.now();
const hostFrame = (m: MultiplayerSyncManager, own: Parameters<MultiplayerSyncManager['update']>[1] = null) => m.update((frameMs += 20), own);

let clock = 1000;
const packet = (peerId: string, over: Partial<Record<keyof NetworkVehiclePacket, unknown>> = {}) => ({
  peerId,
  driverCode: 'ABC',
  teamColorHex: '#112233',
  timestampMs: (clock += 40),
  pos: [10, 0.5, -20],
  quat: [0, 0, 0, 1],
  linVel: [0, 0, 50],
  angVel: [0, 0.1, 0],
  steerAngle: 0.05,
  wheelRPMs: [1000, 1000, 1000, 1000],
  throttle: 1,
  brake: 0,
  trackS: 120,
  speedKmh: 180,
  ...over,
});

const lobbyOf = (hostId: string, trackId: string): LobbyState => ({
  ...VERSIONS,
  hostId,
  settings: { trackId, laps: 3, collisions: 'on', carClass: 'any' },
  players: [{ peerId: hostId, name: 'Host', code: 'HST', color: '#ffffff', ready: true, isHost: true }],
  race: null,
});
const startOf = (trackId: string) => ({
  id: 'race1',
  lightsStartHostMs: 5000,
  holdMs: 500,
  laps: 3,
  collisions: 'on',
  carClass: 'any',
  trackId,
  grid: ['peer_host'],
});

// 0. Bundles: several cars' packets in one message --------------------------------------------------------------------
{
  const cars = Array.from({ length: 23 }, (_, i) => packet(`peer_${i}`, { seq: i, race: { id: 'race1', dist: 1000 + i, fin: null, best: null } }));
  const lean = cars.map((p) => encodeState(p as unknown as StatePacketFields));
  const full = cars.map((p) => encodeState(p as unknown as StatePacketFields, stateInfoJson(p as unknown as StatePacketFields)));
  const one = encodeBundles(lean);
  const decoded = one.length === 1 ? decodeBundle(one[0]) : null;
  const memory = new StateInfoMemory();
  for (const p of cars) memory.set(p.peerId as string, JSON.parse(stateInfoJson(p as unknown as StatePacketFields)));
  const back = decoded?.ok ? decoded.packets.map((b) => decodeState(b, memory)) : [];
  check('bundle: 23 cars in one message, and each comes back as it went', back.length === 23 && back.every((d, i) => d.ok && d.packet.peerId === `peer_${i}` && d.packet.seq === i && Math.abs((d.packet.pos as number[])[0] - 10) < 1e-6));
  const singleBytes = lean.reduce((n, b) => n + b.byteLength, 0);
  check('bundle: costs 3 bytes plus 2 a car over the packets alone', one[0].byteLength === singleBytes + 3 + 2 * 23, `${one[0].byteLength} vs ${singleBytes}`);
  const fat = encodeBundles(full);
  check('bundle: with every car\'s slow fields still one message under the WebRTC-safe size', fat.length === 1 && fat[0].byteLength <= MAX_BUNDLE_BYTES, `${fat.length} × ${fat[0]?.byteLength} bytes`);
  const huge = encodeBundles(Array.from({ length: 40 }, (_, i) => encodeState(packet(`peer_${i}`) as unknown as StatePacketFields, stateInfoJson({ ...packet(`peer_${i}`), name: 'N'.repeat(300) } as unknown as StatePacketFields))));
  const split = huge.map((b) => decodeBundle(b));
  check('bundle: more than fits is split over several, none over the size, no car lost', huge.length > 1 && huge.every((b) => b.byteLength <= MAX_BUNDLE_BYTES) && split.reduce((n, d) => n + (d.ok ? d.packets.length : 0), 0) === 40, `${huge.length} bundles`);
  const bytes = new Uint8Array(one[0]);
  const older = bytes.slice();
  older[1] = PROTOCOL_VERSION - 1;
  const short = bytes.slice(0, bytes.length - 5);
  const lying = bytes.slice();
  lying[2] = 40;
  check('bundle: another version is refused whole', (() => { const d = decodeBundle(older); return !d.ok && d.reason === 'version'; })());
  check('bundle: a cut-off or miscounted one is refused whole', !decodeBundle(short).ok && !decodeBundle(lying).ok && statePacketsOf(short).length === 0);
  check('bundle: a lone packet still reads as one', statePacketsOf(lean[0]).length === 1 && !isBundle(lean[0]) && isBundle(one[0]));
  check('an older game\'s lone packet is refused (its first byte)', (() => { const b = new Uint8Array(lean[0]).slice(); b[0] = PROTOCOL_VERSION - 1; const d = decodeState(b, memory); return !d.ok && d.reason === 'version'; })());
}

// 1. Packet validation ------------------------------------------------------------------------------------------------
{
  const ok = sanitizePacket(packet('peer_ok', { quat: [0, 0, 0, 2], throttle: 7, speedKmh: -5 }));
  check('a well-formed packet is kept', ok !== null);
  check('the quaternion is normalised', ok !== null && Math.abs(ok.quat[3] - 1) < 1e-12, `w ${ok?.quat[3]}`);
  check('throttle and speed are clamped', ok !== null && ok.throttle === 1 && ok.speedKmh === 0);
  const bad: [string, unknown][] = [
    ['NaN position', packet('p_a', { pos: [NaN, 0, 0] })],
    ['Infinity velocity', packet('p_a', { linVel: [Infinity, 0, 0] })],
    ['string in an array', packet('p_a', { wheelRPMs: [1, 2, '3', 4] })],
    ['missing wheel speeds', packet('p_a', { wheelRPMs: undefined })],
    ['short quaternion', packet('p_a', { quat: [0, 0, 1] })],
    ['zero quaternion', packet('p_a', { quat: [0, 0, 0, 0] })],
    ['position far off any circuit', packet('p_a', { pos: [1e9, 0, 0] })],
    ['non-finite timestamp', packet('p_a', { timestampMs: Infinity })],
    ['peer id with markup', packet('<img src=x>')],
    ['not an object', 'hello'],
  ];
  for (const [name, p] of bad) check(`refused: ${name}`, sanitizePacket(p) === null);
  // JSON turns NaN into null: the packet is refused rather than reaching the prediction
  check('refused: NaN after a JSON round trip', sanitizePacket(JSON.parse(JSON.stringify(packet('p_a', { pos: [NaN, 0, 0] })))) === null);
}

// 1b. The binary state packet: what goes in comes out, to the precision it is sent at --------------------------------
{
  const yaw = 0.7;
  const p = {
    ...packet('peer_rt', { pos: [1234.5678, 3.25, -2345.125], quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], linVel: [61.3, -0.4, 28.9], angVel: [0, 0.8125, 0] }),
    seq: 123456,
    sendDelayMs: 4.3,
    hz: true,
    name: 'Round Trip',
    race: { id: 'race9', dist: 12345.5, fin: null, laps: 3, best: 81234, last: 82345, pen: 5, cmp: 'soft' },
  };
  const bytes = encodeState(p as unknown as StatePacketFields, stateInfoJson(p as unknown as StatePacketFields));
  const memory = new StateInfoMemory();
  const d = decodeState(bytes, memory);
  const back = d.ok ? sanitizePacket(d.packet) : null;
  const q = back?.quat ?? [0, 0, 0, 1];
  const angle = 2 * Math.acos(Math.min(1, Math.abs(q[1] * Math.sin(yaw / 2) + q[3] * Math.cos(yaw / 2))));
  check('a state survives the binary round trip', !!back && back.peerId === 'peer_rt' && back.seq === 123456 && back.hz === true && back.name === 'Round Trip' && back.race?.id === 'race9' && back.race.dist === 12345.5 && back.race.pen === 5, `${bytes.byteLength} bytes`);
  check('position to a millimetre, velocity to a tenth of a m/s, heading to a third of a degree',
    !!back && Math.hypot(back.pos[0] - 1234.5678, back.pos[1] - 3.25, back.pos[2] + 2345.125) < 1e-3 && Math.hypot(back.linVel[0] - 61.3, back.linVel[1] + 0.4, back.linVel[2] - 28.9) < 0.1 && angle < 0.006 && Math.abs(back.sendDelayMs! - 4.3) < 0.051,
    `heading off ${(angle * 57.3).toFixed(3)}°`);
  // The receiver keeps a packet's slow fields once it has taken the packet
  if (d.ok && d.info) memory.set('peer_rt', d.info);
  const lean = encodeState({ ...p, seq: 123457 } as unknown as StatePacketFields);
  const dl = decodeState(lean, memory);
  const leanBack = dl.ok ? sanitizePacket(dl.packet) : null;
  check('a packet without the slow fields takes the ones remembered for its car', leanBack?.name === 'Round Trip' && leanBack.race?.dist === 12345.5, `${lean.byteLength} bytes`);
  check("and is dropped when the car's slow fields are not known yet", (decodeState(lean, new StateInfoMemory()) as { reason?: string }).reason === 'no-info');
  const other = new Uint8Array(bytes.slice(0));
  other[0] = PROTOCOL_VERSION + 1;
  check('another protocol version is refused', (decodeState(other.buffer, memory) as { reason?: string }).reason === 'version');
  check('a cut-short packet is refused', (decodeState(bytes.slice(0, 40), memory) as { reason?: string }).reason === 'malformed' && (decodeState(bytes.slice(0, bytes.byteLength - 3), memory) as { reason?: string }).reason === 'malformed');
  // The headlight flash rides in byte 47, which older senders leave at 0: read as no flash
  const flashing = decodeState(encodeState({ ...p, fl: true } as unknown as StatePacketFields), memory);
  const flashBack = flashing.ok ? sanitizePacket(flashing.packet) : null;
  check('a headlight flash survives the binary round trip', flashBack?.fl === true && back?.fl === undefined);
  const olderSender = new Uint8Array(encodeState({ ...p, fl: true } as unknown as StatePacketFields));
  olderSender[47] = 0;
  const olderBack = decodeState(olderSender.buffer, memory);
  check('a packet from before the flash reads as not flashing', olderBack.ok && sanitizePacket(olderBack.packet)?.fl === undefined);
}

// 2. Host: guests are bound to their own id ---------------------------------------------------------------------------
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  const i = internals(host);
  const a = connect(host, 'remote_a');
  const b = connect(host, 'remote_b');
  sendCtl(a, 'peer_a', { type: 'hello', name: 'Alice', code: 'ALI', color: '#ff0000', ...VERSIONS });
  sendCtl(b, 'peer_b', { type: 'hello', name: 'Bob', code: 'BOB', color: '#00ff00', ...VERSIONS });
  check('two guests join the lobby', i.members.size === 2, `${i.members.size} members`);

  sendCtl(a, 'peer_b', { type: 'hello', name: 'Mallory', code: 'MAL', color: '#000000', ...VERSIONS });
  check("a guest can't rename another guest", i.members.get('peer_b')?.name === 'Bob', i.members.get('peer_b')?.name);

  const c = connect(host, 'remote_c');
  sendCtl(c, 'peer_a', { type: 'hello', name: 'Clone', code: 'CLN', color: '#000000', ...VERSIONS });
  check("a new connection can't claim a taken id", c.gamePeerId === undefined && i.members.get('peer_a')?.name === 'Alice');
  sendCtl(c, host.localPeerId, { type: 'hello', name: 'Fake', code: 'FAK', color: '#000000', ...VERSIONS });
  check("a guest can't claim the host's id", c.gamePeerId === undefined);

  // Lobby / start / abort are the host's alone: never passed on
  b.ctl.sent.length = 0;
  sendCtl(a, 'peer_a', { type: 'lobby', lobby: lobbyOf('peer_a', 'chang') });
  sendCtl(a, 'peer_a', { type: 'start', start: startOf('chang') });
  sendCtl(a, 'peer_a', { type: 'abort', id: 'race1' });
  const relayedTypes = b.ctl.sent.map((s) => (JSON.parse(s as string) as { ctl: { type: string } }).ctl.type);
  check('a forged lobby / start / abort is not relayed', !relayedTypes.some((t) => ['lobby', 'start', 'abort'].includes(t)), relayedTypes.join(','));
  check('the host keeps its room', host.isHost && host.lobby?.hostId === host.localPeerId);
  sendCtl(a, 'peer_a', { type: 'ready', ready: true });
  check("a guest's ready is still relayed", b.ctl.sent.some((s) => (JSON.parse(s as string) as { ctl: { type: string } }).ctl.type === 'ready'));

  // State packets: own car only, cleaned before relay
  sendState(a, packet('peer_a'));
  sendState(a, packet('peer_b', { pos: [999, 0, 999] }));
  check("a guest can't move another guest's car", i.peers.has('peer_a') && !i.peers.has('peer_b'));
  b.dc.sent.length = 0;
  // The stray field rides in the packet's slow-field JSON, the only place a forged extra can reach the wire
  const own = packet('peer_a') as unknown as StatePacketFields;
  const stray = 'x'.repeat(100);
  a.dc.onmessage?.({ data: encodeState(own, JSON.stringify({ ...JSON.parse(stateInfoJson(own)), extra: stray })) });
  check('a guest\'s state waits for the host\'s tick', b.dc.sent.length === 0);
  hostFrame(host);
  const raw = b.dc.sent.length === 1 ? b.dc.sent[0] : undefined;
  const relayed = stateSent(raw);
  const carried = raw instanceof ArrayBuffer && new TextDecoder().decode(raw).includes(stray);
  check('the relayed packet is the cleaned one', relayed !== null && !carried);
  b.dc.sent.length = 0;
  sendState(a, packet('peer_a', { pos: [NaN, 0, 0] }));
  hostFrame(host);
  check('a bad packet is not relayed', b.dc.sent.length === 0);
  // A guest never sends a bundle: one from a guest is dropped whole, its cars too
  a.dc.onmessage?.({ data: encodeBundles([encodeState(packet('peer_a') as unknown as StatePacketFields)])[0] });
  hostFrame(host);
  check('a bundle from a guest is dropped (only a relay sends one)', b.dc.sent.length === 0);

  // Flooding: the excess is dropped
  b.dc.sent.length = 0;
  let taken = 0;
  const ingest = host.ingestPacket.bind(host);
  host.ingestPacket = (pkt, ...rest) => {
    if (pkt.peerId === 'peer_a') taken++;
    ingest(pkt, ...rest);
  };
  for (let k = 0; k < 200; k++) sendState(a, packet('peer_a'));
  hostFrame(host);
  check('a flood is cut to the per-second budget', taken <= MAX_STATE_PACKETS_PER_S && b.dc.sent.length === 1, `${taken} of 200 taken, ${b.dc.sent.length} relayed`);
  host.ingestPacket = ingest;
}

// 2a. The host's relay: one bundle per guest per tick, with every car but the guest's own -------------------------------
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  const guests = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((g) => ({ id: `peer_${g}`, entry: connect(host, `remote_${g}`) }));
  for (const g of guests) sendCtl(g.entry, g.id, { type: 'hello', name: g.id, code: 'GST', color: '#ff0000', ...VERSIONS });
  for (const g of guests) g.entry.dc.sent.length = 0;
  for (const g of guests) sendState(g.entry, packet(g.id));
  const own = packet('ignored');
  const { peerId: _p, timestampMs: _t, ...ownFields } = own;
  hostFrame(host, ownFields as unknown as Parameters<MultiplayerSyncManager['update']>[1]);
  const each = guests.map((g) => ({ messages: g.entry.dc.sent.length, cars: statesSent(g.entry.dc.sent).map((p) => p?.peerId) }));
  check(
    'host relay: 8 players, each guest gets ONE message a tick with the other 7 cars (the host\'s too), never its own',
    each.every((e, k) => e.messages === 1 && e.cars.length === 7 && !e.cars.includes(guests[k].id) && e.cars.includes(host.localPeerId)),
    JSON.stringify(each[0]),
  );
  for (const g of guests) g.entry.dc.sent.length = 0;
  hostFrame(host);
  check('host relay: nothing new, nothing sent', guests.every((g) => g.entry.dc.sent.length === 0));
}

// 2c. A big room through its server: the room server says so, the car goes to it at 20 Hz, its bundles come back ------
{
  let now = 50_000;
  const guest = new MultiplayerSyncManager({ clock: () => now });
  const g = guest as unknown as {
    becomeGuest(): void;
    signalVia: string;
    signalingWs: unknown;
    status: { mode: string };
    takeRoomServerRelay(msg: unknown): boolean;
    takeServerStates(data: ArrayBuffer): void;
    peers: Map<string, unknown>;
  };
  g.becomeGuest();
  const toHost = connect(guest, 'room_host');
  const socket = { readyState: 1, sent: [] as (string | ArrayBuffer)[], send(d: string | ArrayBuffer) { this.sent.push(d); }, close() {} };
  g.signalVia = 'server';
  g.signalingWs = socket;
  // Its host is known (its lobby came): the guest pings
  (guest as unknown as { hostId: string }).hostId = 'peer_host';
  g.status = { ...g.status, mode: 'room_guest' };
  const own = packet('x');
  const { peerId: _x, timestampMs: _y, ...ownFields } = own;
  const drive = (frames: number) => {
    for (let f = 0; f < frames; f++) {
      now += 1000 / 60;
      guest.update(now, ownFields as unknown as Parameters<MultiplayerSyncManager['update']>[1]);
    }
  };
  drive(60);
  const directDc = toHost.dc.sent.filter((d) => d instanceof ArrayBuffer).length;
  check('big room: before the switch the car goes to the host over WebRTC at 60 Hz', directDc >= 58 && socket.sent.length === 0, `${directDc} on WebRTC`);
  check('big room: the room server\'s word switches it', g.takeRoomServerRelay({ t: 'relay', mode: 'server' }) && guest.roomRelay === 'server');
  toHost.dc.sent.length = 0;
  toHost.ctl.sent.length = 0;
  drive(60);
  const viaServer = socket.sent.filter((d) => d instanceof ArrayBuffer).length;
  check('big room: then to the room server at 20 Hz, nothing over WebRTC', viaServer >= 19 && viaServer <= 21 && toHost.dc.sent.filter((d) => d instanceof ArrayBuffer).length === 0, `${viaServer} to the server`);
  const pings = socket.sent.filter((d) => typeof d === 'string' && d.includes('"ping"')).length;
  check('big room: clock pings take the same path', pings >= 1 && !toHost.ctl.sent.some((d) => typeof d === 'string' && d.includes('"ping"')), `${pings} pings`);
  const others = ['peer_s1', 'peer_s2', 'peer_s3'].map((id) => encodeState(packet(id, { timestampMs: now - 30 }) as unknown as StatePacketFields, stateInfoJson(packet(id) as unknown as StatePacketFields)));
  g.takeServerStates(encodeBundles(others)[0]);
  drive(1);
  check('big room: a bundle from the room server puts its cars on the road', ['peer_s1', 'peer_s2', 'peer_s3'].every((id) => g.peers.has(id)));
  g.takeServerStates(encodeBundles([encodeState(packet(guest.localPeerId) as unknown as StatePacketFields, stateInfoJson(packet(guest.localPeerId) as unknown as StatePacketFields))])[0]);
  drive(1);
  check('big room: its own car coming back is never drawn', !g.peers.has(guest.localPeerId));
  // The socket drops: the car carries on over WebRTC, at the direct rate, until it is back
  socket.readyState = 3;
  socket.sent.length = 0;
  drive(60);
  const fallback = toHost.dc.sent.filter((d) => d instanceof ArrayBuffer).length;
  check('big room: socket down, the car goes over WebRTC meanwhile', fallback >= 58 && socket.sent.length === 0, `${fallback} on WebRTC`);
  check('big room: back to direct on the server\'s word', g.takeRoomServerRelay({ t: 'relay', mode: 'direct' }) && guest.roomRelay === 'direct');
}

// 2b. Versions: a guest on another version of the game is told so and not let in; a guest leaves a host on another --------
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  const i = internals(host);
  const old = connect(host, 'remote_old');
  sendCtl(old, 'peer_old', { type: 'hello', name: 'Old', code: 'OLD', color: '#ff0000' });
  const other = connect(host, 'remote_other');
  sendCtl(other, 'peer_other', { type: 'hello', name: 'Other', code: 'OTH', color: '#ff0000', ...VERSIONS, proto: PROTOCOL_VERSION + 1 });
  const told = (e: Entry) => e.ctl.sent.some((m) => typeof m === 'string' && (JSON.parse(m) as { ctl: { type: string } }).ctl.type === 'refuse');
  check('a guest of an older version (no version said) is told so and not let in', !i.members.has('peer_old') && told(old));
  check('a guest of another version is told so and not let in', !i.members.has('peer_other') && told(other));
  sendState(old, packet('peer_old'));
  sendCtl(old, 'peer_old', { type: 'ready', ready: true });
  check('nothing more is taken from a refused guest', !i.peers.has('peer_old') && !i.members.has('peer_old'));
  // Nor sent to it: the lobby heartbeat, a start, the host's car and other guests' cars and pings stop at the refusal
  const after = (e: Entry) => e.ctl.sent.slice(e.ctl.sent.findIndex((m) => typeof m === 'string' && m.includes('"refuse"')) + 1);
  const late = connect(host, 'remote_late');
  sendCtl(late, 'peer_late', { type: 'hello', name: 'Late', code: 'LAT', color: '#00ff00', ...VERSIONS });
  host.setLobbySettings({ laps: 7 });
  host.startRace();
  host.update(5000, { driverCode: 'HST', teamColorHex: '#ffffff', pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 });
  sendState(late, packet('peer_late'));
  sendCtl(late, 'peer_late', { type: 'ping', t0: 1 });
  check('nothing more is sent to a refused guest', after(old).length === 0 && old.dc.sent.length === 0 && late.dc.sent.length > 0, `${after(old).length} control messages, ${old.dc.sent.length} states after the refusal`);
  const same = connect(host, 'remote_same');
  sendCtl(same, 'peer_same', { type: 'hello', name: 'Same', code: 'SAM', color: '#00ff00', ...VERSIONS });
  check('a guest of this version is let in', i.members.has('peer_same') && !told(same));

  for (const [label, lobby] of [
    ['an older host (no version said)', { ...lobbyOf('peer_host', 'chang'), proto: undefined }],
    ['a host on another physics revision', { ...lobbyOf('peer_host', 'chang'), sim: VERSIONS.sim + 1 }],
  ] as const) {
    const guest = new MultiplayerSyncManager();
    internals(guest).becomeGuest();
    const toHost = connect(guest, 'remote_host');
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby });
    check(`a guest leaves ${label}, and says why`, guest.hostId === null && guest.status.state === 'error' && /version/.test(guest.status.statusText), guest.status.statusText);
  }
  const refused = new MultiplayerSyncManager();
  internals(refused).becomeGuest();
  const toHost = connect(refused, 'remote_host');
  sendCtl(toHost, 'peer_host', { type: 'refuse', reason: 'version' });
  check('a guest the host refuses leaves, and says why', refused.status.state === 'error' && /version/.test(refused.status.statusText));
}

// 3. Guest: only the host it dialled runs the room ---------------------------------------------------------------------
{
  const guest = new MultiplayerSyncManager();
  const i = internals(guest);
  i.becomeGuest();
  const toHost = connect(guest, 'remote_host');
  let started: string | null = null;
  guest.onRaceStart = (s) => (started = s.trackId);

  sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyOf('peer_host', 'rwanda_official_short') });
  check('the guest follows its host', guest.hostId === 'peer_host' && guest.lobby?.settings.trackId === 'rwanda_official_short');

  // A forged lobby that reached the guest anyway (e.g. an old host build that relays it)
  sendCtl(toHost, 'peer_x', { type: 'lobby', lobby: lobbyOf('peer_x', 'chang') });
  check('a lobby naming another host is ignored', guest.hostId === 'peer_host' && guest.lobby?.settings.trackId === 'rwanda_official_short');
  sendCtl(toHost, 'peer_x', { type: 'lobby', lobby: lobbyOf('peer_host', 'chang') });
  check("a lobby sent under the host's id by someone else is ignored", guest.lobby?.settings.trackId === 'rwanda_official_short');
  sendCtl(toHost, 'peer_x', { type: 'start', start: startOf('chang') });
  check('a start from a guest is ignored', started === null);
  sendCtl(toHost, 'peer_host', { type: 'start', start: startOf('rwanda_official_short') });
  check("the host's start goes through", started === 'rwanda_official_short');

  // A same-browser tab can't redirect a guest that is connected to a host over WebRTC
  (guest as unknown as { handleEnvelope(env: unknown, via: null): void }).handleEnvelope(
    { ctl: { type: 'lobby', lobby: lobbyOf('peer_tab', 'chang') }, from: 'peer_tab' },
    null
  );
  check('a lobby from another tab is ignored while connected', guest.hostId === 'peer_host');
}

// 4. Race lifecycle, presence and connection status ------------------------------------------------------------------
/** The checks that wait on a promise; the result below waits for them */
let manualChecks: Promise<void> = Promise.resolve();
{
  interface More {
    lastHostLobbyMs: number;
    memberSeenMs: Map<string, number>;
    manualPendingPc: unknown;
    tickControl(nowMs: number): void;
    handleEnvelope(env: unknown, via: null): void;
  }
  const more = (m: MultiplayerSyncManager) => m as unknown as More & Internals;
  const raceOf = (id: string) => ({ ...startOf('rwanda_official_short'), id });
  const lobbyWith = (hostId: string, race: ReturnType<typeof raceOf> | null) => ({ ...lobbyOf(hostId, 'rwanda_official_short'), race });
  const pong = (entry: Entry, from: string) => sendCtl(entry, from, { type: 'pong', t0: performance.now() - 20, now: 50_000 });

  // Guest: the race follows the host's lobby, a left race stays left
  {
    const guest = new MultiplayerSyncManager();
    const i = more(guest);
    i.becomeGuest();
    const toHost = connect(guest, 'remote_host');
    const events: string[] = [];
    guest.onRaceStart = (s) => events.push(`start ${s.id}`);
    guest.onRaceAbort = (id) => events.push(`abort ${id}`);

    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r1')) });
    check('a race in the lobby waits for the host clock', events.length === 0, events.join());
    pong(toHost, 'peer_host');
    check('a guest that missed the start joins from the lobby once the clock is measured', events.join() === 'start r1', events.join());
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r1')) });
    check('the repeating lobby starts it only once', events.length === 1, events.join());

    guest.leaveRace();
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r1')) });
    sendCtl(toHost, 'peer_host', { type: 'start', start: raceOf('r1') });
    pong(toHost, 'peer_host');
    check('a race the guest left is not joined again', events.length === 1, events.join());

    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r2')) });
    check("the host's next race is joined", events.join() === 'start r1,start r2', events.join());
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r3')) });
    check('a missed restart: the old race ends and the new one starts', events.join() === 'start r1,start r2,abort r2,start r3', events.join());
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', null) });
    check('a missed abort: the race ends once the lobby has none', events[events.length - 1] === 'abort r3', events.join());
    sendCtl(toHost, 'peer_host', { type: 'lobby', lobby: lobbyWith('peer_host', raceOf('r3')) });
    check('an ended race is not joined again from a stale lobby', events[events.length - 1] === 'abort r3', events.join());

    i.handleEnvelope({ ctl: { type: 'start', start: raceOf('r4') }, from: 'peer_host' }, null);
    check("another tab's copy of the start waits for the host connection's own", !events.includes('start r4'), events.join());
    sendCtl(toHost, 'peer_host', { type: 'start', start: raceOf('r4') });
    check('the start on the host connection goes through', events[events.length - 1] === 'start r4', events.join());

    // A new host: its clock is measured afresh and the old host's race is over here
    i.lastHostLobbyMs = -1e12;
    sendCtl(toHost, 'peer_h2', { type: 'lobby', lobby: lobbyWith('peer_h2', null) });
    check('a host change ends the race and the clock sync', events[events.length - 1] === 'abort r4' && !guest.clockSynced && guest.hostNowMs(1000) === 1000, events.join());
  }

  // Host: any traffic keeps a guest in the lobby, and brings back one dropped for silence
  {
    const host = new MultiplayerSyncManager();
    host.hostLocal();
    const i = more(host);
    const a = connect(host, 'remote_a');
    sendCtl(a, 'peer_a', { type: 'hello', name: 'Alice', code: 'ALI', color: '#ff0000', ...VERSIONS });
    i.memberSeenMs.set('peer_a', performance.now() - 7000);
    sendCtl(a, 'peer_a', { type: 'ready', ready: true });
    i.tickControl(performance.now() + 2000);
    check("a guest's ready keeps it in the lobby", i.members.has('peer_a'));
    i.tickControl(performance.now() + 9000);
    check('a guest silent for 8 s leaves the lobby', !i.members.has('peer_a') && !host.lobby?.players.some((p) => p.peerId === 'peer_a'));
    sendState(a, packet('peer_a'));
    check('its next packet brings it back, as it was', i.members.get('peer_a')?.name === 'Alice' && host.lobby?.players.some((p) => p.peerId === 'peer_a' && p.ready) === true);
  }

  // Connection status: one way out per peer, whichever event comes first
  {
    const host = new MultiplayerSyncManager();
    host.hostLocal();
    const i = more(host);
    const a = connect(host, 'remote_a');
    const b = connect(host, 'remote_b');
    let closedA = 0;
    a.pc.close = () => void closedA++;
    sendCtl(a, 'peer_a', { type: 'hello', name: 'Alice', code: 'ALI', color: '#ff0000', ...VERSIONS });
    host.status = { ...host.status, mode: 'room_host', roomCode: 'ABCDEF' };
    a.dc.onclose?.();
    check('a closed channel closes the whole connection and drops the member', closedA === 1 && !i.rtcPeers.has('remote_a') && !i.members.has('peer_a'));
    check('another player still connected: still connected', host.status.state === 'connected' && host.status.connectedWebRtcPeers === 1, JSON.stringify(host.status));
    check("the lost connection can't report itself a second time", a.pc.onconnectionstatechange === null);
    b.dc.onclose?.();
    check('the last player gone: the room host waits for players again', host.status.state === 'signaling' && host.status.statusText.includes('ABCDEF'), JSON.stringify(host.status));

    const guest = new MultiplayerSyncManager();
    more(guest).becomeGuest();
    const toHost = connect(guest, 'remote_host');
    guest.status = { ...guest.status, mode: 'room_guest', state: 'connected' };
    toHost.dc.onclose?.();
    check('a guest that lost its host says so, and stops waiting', guest.status.state === 'error' && /host/i.test(guest.status.statusText), JSON.stringify(guest.status));
  }

  // Regressions (#7, #8): host qualifying enforces 10 s floor on P2P laps & state packets, rejects cross-track laps, and aborts on track change
  {
    const host = new MultiplayerSyncManager();
    host.hostLocal();
    host.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, 'lc26', 'spa');
    host.setLobbySettings({ trackId: 'spa', qualifyingMinutes: 3 });
    const goodGuest = connect(host, 'remote_good');
    const wrongTrackGuest = connect(host, 'remote_wrong');
    sendCtl(goodGuest, 'peer_good', { type: 'hello', name: 'Good', code: 'GOD', color: '#00ff00', trackId: 'spa', ...VERSIONS });
    sendCtl(wrongTrackGuest, 'peer_wrong', { type: 'hello', name: 'Wrong', code: 'WRG', color: '#ff00ff', trackId: 'norisring', ...VERSIONS });
    const session = host.startQualifying();
    const qid = session?.id ?? '';
    // Forged sub-10s lap over quali_lap & state packet are both rejected
    sendCtl(goodGuest, 'peer_good', { type: 'quali_lap', id: qid, bestLapMs: 5_000 });
    sendState(goodGuest, { ...packet('peer_good'), race: { id: qid, dist: 1000, fin: null, best: 4_000 } });
    // Valid-length lap from a guest on the wrong circuit (Norisring vs Spa) is rejected
    sendCtl(wrongTrackGuest, 'peer_wrong', { type: 'quali_lap', id: qid, bestLapMs: 42_000 });
    sendState(wrongTrackGuest, { ...packet('peer_wrong'), race: { id: qid, dist: 1000, fin: null, best: 41_000 } });
    // Legitimate >= 10s lap from guest on Spa is accepted
    sendCtl(goodGuest, 'peer_good', { type: 'quali_lap', id: qid, bestLapMs: 92_500 });
    const times = host.activeQualifying?.times ?? [];
    const goodRow = times.find((t) => t.peer === 'peer_good');
    const wrongRow = times.find((t) => t.peer === 'peer_wrong');
    check(
      'host qualifying rejects sub-10s P2P laps and cross-track laps while accepting valid on-track laps',
      goodRow?.ms === 92_500 && wrongRow?.ms === null,
      JSON.stringify(times),
    );
    // Changing circuit mid-qualifying aborts the qualifying session instead of shifting the track under everyone
    host.setLobbySettings({ trackId: 'monza' });
    check('changing circuit mid-qualifying aborts active qualifying', host.activeQualifying === null);
  }

  // Manual connection: an answered offer is no longer the pending one, and not connected until its channel opens
  manualChecks = (async () => {
    const g = globalThis as unknown as { RTCSessionDescription?: unknown };
    const hadDesc = g.RTCSessionDescription;
    g.RTCSessionDescription = class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    };
    const host = new MultiplayerSyncManager();
    host.hostLocal();
    const i = more(host);
    i.manualPendingPc = { setRemoteDescription: async () => {}, close() {} };
    await host.acceptManualAnswer(btoa(JSON.stringify({ type: 'answer', sdp: 'v=0' })));
    check('an answered offer is no longer the pending one (a second guest can be offered)', i.manualPendingPc === null);
    check('answered is not yet connected', host.status.state === 'signaling', JSON.stringify(host.status));
    g.RTCSessionDescription = hadDesc;
  })();
}

// 9. A league's race control: spectators off the grid, race directors only by the host's say ----------------------------
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  const i = internals(host);
  const drv = connect(host, 'remote_drv');
  const fan = connect(host, 'remote_fan');
  const rd = connect(host, 'remote_rd');
  sendCtl(drv, 'peer_drv', { type: 'hello', name: 'Driver', code: 'DRV', color: '#ff0000', ...VERSIONS });
  sendCtl(fan, 'peer_fan', { type: 'hello', name: 'Fan', code: 'FAN', color: '#00ff00', ...VERSIONS, watch: true });
  // A guest's hello can't make it race director (the field isn't even on the wire)
  sendCtl(rd, 'peer_rd', { type: 'hello', name: 'Steward', code: 'STW', color: '#0000ff', ...VERSIONS, director: true });
  const inLobby = (id: string) => host.lobby?.players.find((p) => p.peerId === id);
  check('a spectator joins the lobby marked as one', inLobby('peer_fan')?.spectator === true && inLobby('peer_drv')?.spectator === undefined);
  check("a guest can't make itself race director", inLobby('peer_rd')?.director === undefined);
  check('the host is a race director', inLobby(host.localPeerId)?.director === true && host.isDirector);
  sendCtl(fan, 'peer_fan', { type: 'ready', ready: true });
  check("a spectator can't be ready", inLobby('peer_fan')?.ready === false);
  check('the host makes a member race director', host.setDirector('peer_rd', true) && inLobby('peer_rd')?.director === true);
  sendCtl(rd, 'peer_rd', { type: 'hello', name: 'Steward', code: 'STW', color: '#0000ff', ...VERSIONS });
  check("a member's hello again keeps the host's say", inLobby('peer_rd')?.director === true);
  const calls: string[] = [];
  const flags: string[] = [];
  host.onDirectorCall = (from, msg) => calls.push(`${from}:${msg.peer}:${msg.action.kind}`);
  host.onFlagRequest = (from, msg) => flags.push(`${from}:${msg.flag.kind}`);
  const start = host.startRace();
  check('a spectator gets no grid slot', start !== null && !start.grid.includes('peer_fan') && start.grid.includes('peer_drv') && start.grid.includes('peer_rd'), start?.grid.join());
  const id = start?.id ?? '';
  sendCtl(rd, 'peer_rd', { type: 'director', id, peer: 'peer_drv', action: { kind: 'drive_through' } });
  sendCtl(rd, 'peer_rd', { type: 'race_flag', id, flag: { kind: 'fcy', limitKmh: 60 } });
  sendCtl(drv, 'peer_drv', { type: 'director', id, peer: 'peer_rd', action: { kind: 'dq' } });
  sendCtl(fan, 'peer_fan', { type: 'race_flag', id, flag: { kind: 'red' } });
  sendCtl(rd, 'peer_rd', { type: 'director', id: 'old-race', peer: 'peer_drv', action: { kind: 'dq' } });
  check("a race director's call reaches the host; nobody else's, nor one for another race", calls.join() === 'peer_rd:peer_drv:drive_through', calls.join());
  check("a race director's flag reaches the host; a spectator's doesn't", flags.join() === 'peer_rd:fcy', flags.join());
  // Not passed on: a call is the host's to make
  const typesTo = (e: Entry) => e.ctl.sent.map((m) => (typeof m === 'string' ? (JSON.parse(m) as { ctl: { type: string } }).ctl.type : ''));
  check("a race director's messages aren't relayed to the other guests", !typesTo(drv).includes('director') && !typesTo(fan).includes('race_flag'));
  host.setDirector('peer_rd', false);
  sendCtl(rd, 'peer_rd', { type: 'director', id, peer: 'peer_drv', action: { kind: 'warning' } });
  check('a race director no more is not heard', calls.length === 1);
  host.setRaceFlag({ id, kind: 'fcy', n: 1, atS: 30, limitKmh: 60 });
  check("the race's flag goes out in the lobby", host.lobby?.raceFlag?.kind === 'fcy' && host.lobby.raceFlag.limitKmh === 60);
  const again = host.restartRace();
  check('a restart starts a new race without the spectator, the flag gone', again !== null && again.id !== id && !again.grid.includes('peer_fan') && host.lobby?.raceFlag === undefined, again?.grid.join());
  host.setWatching(true);
  check("a host watching isn't on the next grid", host.watching && inLobby(host.localPeerId)?.spectator === true && host.startRace()?.grid.includes(host.localPeerId) === false);
  void i;
}

// 10. A late spectator: the host sends it the race late; a race director watching and the drivers get it live --------
{
  let now = 5_000_000;
  const host = new MultiplayerSyncManager({ clock: () => now });
  host.hostLocal();
  const drv = connect(host, 'remote_d2');
  const fan = connect(host, 'remote_f2');
  const rd = connect(host, 'remote_r2');
  sendCtl(drv, 'peer_d2', { type: 'hello', name: 'Driver', code: 'DRV', color: '#ff0000', ...VERSIONS });
  sendCtl(fan, 'peer_f2', { type: 'hello', name: 'Fan', code: 'FAN', color: '#00ff00', ...VERSIONS, watch: true });
  sendCtl(rd, 'peer_r2', { type: 'hello', name: 'Steward', code: 'STW', color: '#0000ff', ...VERSIONS, watch: true });
  host.setDirector('peer_r2', true);
  host.setLobbySettings({ watchDelayS: 15 });
  check('the room keeps its spectator delay', host.lobby?.settings.watchDelayS === 15);
  host.setLobbySettings({ watchDelayS: 7 as 15 });
  check('a delay the game does not offer is live', host.lobby?.settings.watchDelayS === undefined);
  host.setLobbySettings({ watchDelayS: 15 });
  for (const e of [drv, fan, rd]) {
    e.ctl.sent.length = 0;
    e.dc.sent.length = 0;
  }
  const types = (e: Entry) => e.ctl.sent.map((m) => (typeof m === 'string' ? (JSON.parse(m) as { ctl: { type: string } }).ctl.type : ''));
  host.startRace();
  sendState(drv, packet('peer_d2'));
  hostFrame(host);
  check('a late spectator gets the start later; a race director watching and the driver at once', !types(fan).includes('start') && types(rd).includes('start') && types(drv).includes('start'), types(fan).join());
  check("and the cars later; the race director's at once", fan.dc.sent.length === 0 && rd.dc.sent.length > 0, `${fan.dc.sent.length} / ${rd.dc.sent.length}`);
  sendCtl(fan, 'peer_f2', { type: 'ping', t0: 1 });
  check('its clock stays live: a pong at once', types(fan).includes('pong'), types(fan).join());
  now += 14_000;
  hostFrame(host);
  check('nothing of the race before its delay is up', !types(fan).includes('start') && fan.dc.sent.length === 0);
  now += 1_100;
  hostFrame(host);
  const fanTypes = types(fan);
  check('then the race as it was, in order', fanTypes.includes('start') && fan.dc.sent.length > 0 && fanTypes.indexOf('pong') < fanTypes.indexOf('start'), fanTypes.join());
  sendState(drv, packet('peer_d2'));
  hostFrame(host);
  const queued = fan.dc.sent.length;
  host.setDirector('peer_f2', true);
  hostFrame(host);
  check('made race director, it gets the rest at once and goes live', fan.dc.sent.length > queued, `${queued} -> ${fan.dc.sent.length}`);
}

// 11. Back after a reload: the same driver (its tab's id), still race director, asks for its car; only the host answers -
{
  // A tab's session storage, as the browser keeps it across a reload
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  type Keeper = { keepGuestPeerId(): void };
  const first = new MultiplayerSyncManager();
  (first as unknown as Keeper).keepGuestPeerId();
  const reloaded = new MultiplayerSyncManager();
  const otherTab = reloaded.localPeerId;
  (reloaded as unknown as Keeper).keepGuestPeerId();
  check("a guest's reloaded page joins under its tab's id", reloaded.localPeerId === first.localPeerId && otherTab !== first.localPeerId);
  store.set('lc.roomGuestPeer', 'host');
  const odd = new MultiplayerSyncManager();
  const own = odd.localPeerId;
  (odd as unknown as Keeper).keepGuestPeerId();
  check('an id in storage that is no peer id is not taken', odd.localPeerId === own);
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;

  let now = 7_000_000;
  const host = new MultiplayerSyncManager({ clock: () => now });
  host.hostLocal();
  type HostInternals = { losePeer(e: Entry): void; activeRace: { id: string } | null };
  const hi = host as unknown as HostInternals;
  const drv = connect(host, 'remote_d3');
  const fan = connect(host, 'remote_f3');
  sendCtl(drv, 'peer_d3', { type: 'hello', name: 'Driver', code: 'DRV', color: '#ff0000', ...VERSIONS });
  sendCtl(fan, 'peer_f3', { type: 'hello', name: 'Fan', code: 'FAN', color: '#00ff00', ...VERSIONS, watch: true });
  host.setDirector('peer_d3', true);
  const start = host.startRace();
  const id = start?.id ?? '';
  const inLobby = (pid: string) => host.lobby?.players.find((p) => p.peerId === pid);
  // Its page reloads: the connection goes
  hi.losePeer(drv);
  check('a driver whose connection went leaves the lobby', inLobby('peer_d3') === undefined);
  const back = connect(host, 'remote_d3b');
  sendCtl(back, 'peer_d3', { type: 'hello', name: 'Driver', code: 'DRV', color: '#ff0000', ...VERSIONS });
  check('back under the same id: in the lobby again, still race director', inLobby('peer_d3')?.director === true);
  const asked: string[] = [];
  host.onRejoin = (from, msg) => asked.push(`${from}:${msg.id}`);
  sendCtl(back, 'peer_d3', { type: 'rejoin', id });
  sendCtl(back, 'peer_d3', { type: 'rejoin', id });
  check("the host is asked for the car once, not again at once", asked.join() === `peer_d3:${id}`, asked.join());
  now += 2_100;
  sendCtl(back, 'peer_d3', { type: 'rejoin', id: 'old-race' });
  check('nor for another race', asked.length === 1);
  sendCtl(fan, 'peer_f3', { type: 'rejoin', id });
  check('a spectator coming in late asks too (for the calls so far)', asked.length === 2 && asked[1] === `peer_f3:${id}`);
  const typesTo = (e: Entry) => e.ctl.sent.map((m) => (typeof m === 'string' ? (JSON.parse(m) as { ctl: { type: string } }).ctl.type : ''));
  check("a rejoin isn't passed on to the other guests", !typesTo(fan).includes('rejoin'));
  host.sendResume('peer_d3', id, { dist: 5000, laps: [60000], best: 60000, pen: 0, serve: [] });
  const resumeTo = back.ctl.sent.map((m) => (typeof m === 'string' ? (JSON.parse(m) as { ctl: { type: string }; to?: string }) : null)).find((e) => e?.ctl.type === 'resume');
  check('the answer is addressed to that driver', resumeTo?.to === 'peer_d3');
  void hi;

  // The guest's side: asks until the host answers, takes the answer from its host alone
  let gnow = 9_000_000;
  const guest = new MultiplayerSyncManager({ clock: () => gnow });
  const gi = guest as unknown as Internals & { activeRace: unknown };
  gi.becomeGuest();
  const link = connect(guest, 'remote_host3');
  gi.hostId = 'peer_host3';
  gi.activeRace = { ...startOf('spa'), id: 'race-r', grid: ['peer_host3', guest.localPeerId] };
  const resumes: unknown[] = [];
  guest.onRaceResume = (msg) => resumes.push(msg);
  guest.requestRejoin('race-r', true);
  const rejoins = () => typesTo(link).filter((t) => t === 'rejoin').length;
  check('a reloaded guest asks its host for its car', rejoins() === 1);
  gnow += 3_100;
  guest.update(gnow, null);
  check('and again while no answer comes', rejoins() === 2, String(rejoins()));
  sendCtl(link, 'peer_evil', { type: 'resume', id: 'race-r', car: { dist: 99999, laps: [], best: null, pen: 0, serve: [] } });
  check("an answer from anyone but its host is ignored", resumes.length === 0);
  sendCtl(link, 'peer_host3', { type: 'resume', id: 'race-r', car: { dist: 5000, laps: [60000], best: 60000, pen: 0, serve: [] } });
  sendCtl(link, 'peer_host3', { type: 'resume', id: 'race-r', car: { dist: 1, laps: [], best: null, pen: 0, serve: [] } });
  check("its host's answer is taken, once", resumes.length === 1);
  gnow += 3_100;
  guest.update(gnow, null);
  check('then it stops asking', rejoins() === 2);
}

// 12. A league's entry list: car numbers and teams only by the host's say, one number a car, kept for the next night ----
{
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  const ann = connect(host, 'remote_ann');
  const bob = connect(host, 'remote_bob');
  const fan = connect(host, 'remote_efan');
  sendCtl(ann, 'peer_ann', { type: 'hello', name: 'Ann Lee', code: 'ANN', color: '#ff0000', ...VERSIONS, number: '1', team: 'Mine' });
  sendCtl(bob, 'peer_bob', { type: 'hello', name: 'Bob', code: 'BOB', color: '#00ff00', ...VERSIONS });
  sendCtl(fan, 'peer_efan', { type: 'hello', name: 'Fan', code: 'FAN', color: '#0000ff', ...VERSIONS, watch: true });
  const row = (id: string) => host.lobby?.players.find((p) => p.peerId === id);
  check("a guest can't give itself a number or a team", row('peer_ann')?.number === undefined && row('peer_ann')?.team === undefined);
  check('the host gives a driver a number and a team', host.setEntry('peer_ann', { number: '07', team: 'Blue Kite' }) === 'ok' && row('peer_ann')?.number === '07' && row('peer_ann')?.team === 'Blue Kite');
  check("another driver can't have the same number", host.setEntry('peer_bob', { number: '07' }) === 'taken' && row('peer_bob')?.number === undefined);
  check("7 isn't 07", host.setEntry('peer_bob', { number: '7', team: 'Blue Kite' }) === 'ok' && row('peer_bob')?.number === '7');
  check('a bad number is left out', host.setEntry(host.localPeerId, { number: '1234', team: 'Host Racing' }) === 'ok' && row(host.localPeerId)?.number === undefined && row(host.localPeerId)?.team === 'Host Racing');
  check("a guest can't set entries", new MultiplayerSyncManager().setEntry('peer_ann', { number: '9' }) === 'none');
  sendCtl(ann, 'peer_ann', { type: 'hello', name: 'Ann Lee', code: 'ANN', color: '#ff0000', ...VERSIONS });
  check("a driver's hello again keeps their entry", row('peer_ann')?.number === '07');
  const lobbyOut = (e: Entry) =>
    e.ctl.sent
      .map((m) => (typeof m === 'string' ? (JSON.parse(m) as { ctl: { type: string; lobby?: LobbyState } }).ctl : null))
      .filter((c) => c?.type === 'lobby')
      .pop()?.lobby;
  check('the entry list goes out to everyone in the lobby', lobbyOut(fan)?.players.find((p) => p.peerId === 'peer_ann')?.number === '07');
  // The next race night: a new room on the same machine, the driver's name typed another way
  const nextNight = new MultiplayerSyncManager();
  nextNight.hostLocal();
  const again = connect(nextNight, 'remote_ann2');
  sendCtl(again, 'peer_ann2', { type: 'hello', name: '  ann   LEE ', code: 'ANN', color: '#ff0000', ...VERSIONS });
  const back = nextNight.lobby?.players.find((p) => p.peerId === 'peer_ann2');
  check("the next night's room knows the driver's number and team", back?.number === '07' && back.team === 'Blue Kite');
  check('clearing an entry takes it off', nextNight.setEntry('peer_ann2', {}) === 'ok' && nextNight.lobby?.players.find((p) => p.peerId === 'peer_ann2')?.number === undefined);
  // A guest reading a lobby: a number that isn't one, a team with markup, both dropped or cleaned
  const read = sanitizeLobby({
    hostId: 'peer_h',
    settings: { trackId: 'spielberg', laps: 3, collisions: 'on', carClass: 'any' },
    players: [{ peerId: 'peer_x', name: 'X', code: 'XXX', color: '#ffffff', ready: true, isHost: true, number: '12a', team: '<b>Red</b>\u0007 Team' }],
    race: null,
  });
  check('a lobby with a bad number or a marked-up team is cleaned', read?.players[0].number === undefined && read?.players[0].team === 'bRed/b Team', JSON.stringify(read?.players[0]));
  delete (globalThis as { localStorage?: unknown }).localStorage;
}

void manualChecks.then(() => {
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll multiplayer security checks passed.');
});
