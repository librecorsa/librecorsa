/**
 * Headless verification of centralized peer teardown, timer clearing, and bounded state cleanup in
 * MultiplayerSyncManager and StateRelay.
 *
 *   npx tsx scripts/verify/verify-multiplayer-cleanup.ts
 */
import { StateRelay } from '../../src/lib/net/state-relay';
import type { StatePacketFields } from '../../src/lib/net/state-codec';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  binaryType = 'blob';
  sent: (string | ArrayBuffer)[] = [];
  onmessage: ((ev: { data: unknown }) => void | Promise<void>) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }
}

class FakeDataChannel {
  readyState: 'connecting' | 'open' | 'closed' = 'open';
  binaryType = 'arraybuffer';
  closed = false;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: (string | ArrayBuffer)[] = [];
  constructor(public label: string) {}
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 'closed';
    this.onclose?.();
  }
}

interface PcBehavior {
  failCreateOffer?: boolean;
  failSetLocal?: boolean;
  failSetRemote?: boolean;
  failCreateAnswer?: boolean;
  deferCreateOffer?: { promise: Promise<void>; resolve: () => void };
  deferSetRemote?: { promise: Promise<void>; resolve: () => void };
}

let nextPcBehavior: PcBehavior = {};

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];
  connectionState: 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed' = 'new';
  iceGatheringState: 'new' | 'gathering' | 'complete' = 'complete';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  closed = false;
  onicecandidate: ((ev: { candidate: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((ev: { channel: FakeDataChannel }) => void) | null = null;
  channels: FakeDataChannel[] = [];
  private behavior: PcBehavior;

  constructor() {
    this.behavior = nextPcBehavior;
    nextPcBehavior = {};
    FakeRTCPeerConnection.instances.push(this);
  }

  createDataChannel(label: string): FakeDataChannel {
    const ch = new FakeDataChannel(label);
    this.channels.push(ch);
    return ch;
  }

  async createOffer(): Promise<{ type: string; sdp: string }> {
    if (this.behavior.deferCreateOffer) await this.behavior.deferCreateOffer.promise;
    if (this.behavior.failCreateOffer) throw new Error('createOffer failed');
    return { type: 'offer', sdp: 'v=0\r\n' };
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    if (this.behavior.failCreateAnswer) throw new Error('createAnswer failed');
    return { type: 'answer', sdp: 'v=0\r\n' };
  }

  async setLocalDescription(desc: { type: string; sdp: string }): Promise<void> {
    if (this.behavior.failSetLocal) throw new Error('setLocalDescription failed');
    this.localDescription = desc;
  }

  async setRemoteDescription(desc: { type: string; sdp: string }): Promise<void> {
    if (this.behavior.deferSetRemote) await this.behavior.deferSetRemote.promise;
    if (this.behavior.failSetRemote) throw new Error('setRemoteDescription failed');
    this.remoteDescription = desc;
  }

  async addIceCandidate(): Promise<void> {}
  addEventListener(): void {}
  removeEventListener(): void {}

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
    this.onconnectionstatechange?.();
  }
}

class FakeRTCSessionDescription {
  type: string;
  sdp: string;
  constructor(init: { type: string; sdp: string }) {
    this.type = init.type;
    this.sdp = init.sdp;
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let clock = 10_000;
let onlineRoomsEnabled = true;
process.env.NEXT_PUBLIC_ONLINE_API = 'https://librecorsa.test/api';
Object.assign(globalThis, {
  window: globalThis,
  WebSocket: FakeWebSocket,
  RTCPeerConnection: FakeRTCPeerConnection,
  RTCSessionDescription: FakeRTCSessionDescription,
  RTCIceCandidate: class {
    constructor(public init: unknown) {}
  },
  fetch: async () =>
    new Response(
      JSON.stringify({
        rooms: onlineRoomsEnabled,
        relay: false,
        races: true,
        board: true,
        raceSlotS: 900,
      })
    ),
  localStorage: { getItem: () => null, setItem() {} },
  sessionStorage: { getItem: () => null, setItem() {} },
});
Object.defineProperty(globalThis.performance, 'now', { value: () => clock });

const tick = () => new Promise((r) => setTimeout(r, 0));

const sampleState = (peerId: string): StatePacketFields => ({
  peerId,
  driverCode: 'TST',
  teamColorHex: '#E10600',
  timestampMs: 1000,
  pos: [0, 0, 0],
  quat: [0, 0, 0, 1],
  linVel: [0, 0, 0],
  angVel: [0, 0, 0],
  steerAngle: 0,
  wheelRPMs: [0, 0, 0, 0],
  throttle: 0,
  brake: 0,
  trackS: 0,
  speedKmh: 0,
  seq: 1,
});

interface PeerEntryView {
  remoteId: string;
  pc: FakeRTCPeerConnection;
  dc: FakeDataChannel | null;
  ctl?: FakeDataChannel | null;
  gamePeerId?: string;
  graceTimer?: ReturnType<typeof setTimeout> | null;
}

interface ManagerInternals {
  rtcPeers: Map<string, PeerEntryView>;
  manualPendingPc: FakeRTCPeerConnection | null;
  signalingWs: FakeWebSocket | null;
  raceWs: FakeWebSocket | null;
  raceKeepaliveTimer: ReturnType<typeof setInterval> | null;
  watchQueues: Map<PeerEntryView, { atMs: number; ctl?: string; dc?: ArrayBuffer }[]>;
  p2pRelay: StateRelay<unknown>;
  rtts: Map<string, number>;
  rttSamples: Map<string, { atMs: number; rttMs: number }[]>;
  members: Map<string, { peerId: string; name: string; code: string; color: string; ready: boolean; isHost: boolean }>;
  memberSeenMs: Map<string, number>;
  lapsedMembers: Map<string, { member: unknown; lapsedAtMs: number }>;
  rejoinAnsweredMs: Map<string, number>;
  aiLimits: Map<string, number>;
  timedAware: Set<string>;
  botSends: Map<string, unknown>;
  activeRace: { id: string } | null;
  offerToHost(hostRemoteId: string, connId: string): Promise<{ entry: PeerEntryView; sdp: unknown }>;
  answerOffer(remoteId: string, sdp: { type: string; sdp: string }, connId: string): Promise<{ entry: PeerEntryView; sdp: unknown }>;
  handleBrokerOffer(remoteId: string, sdp: { type: string; sdp: string }, connId: string): Promise<void>;
  dropUnansweredPeer(remoteId: string): void;
  closeManualPeer(pc: FakeRTCPeerConnection): void;
  closePeers(): void;
  losePeer(entry: PeerEntryView, strictNat?: boolean): void;
  becomeGuest(): void;
  becomeHost(keepSession?: boolean): void;
  lapseMember(peerId: string): void;
  dropMember(peerId: string): void;
  memberHeard(peerId: string, nowMs: number): void;
  handleEnvelope(env: unknown, via: PeerEntryView | null): void;
  tickControl(nowMs: number): void;
}

async function main() {
  const { MultiplayerSyncManager } = await import('../../src/lib/sim/multiplayer-sync');

  // 1. StateRelay.clear()
  {
    const relay = new StateRelay<string>();
    relay.put('a', sampleState('peer_a'), true);
    relay.put('b', sampleState('peer_b'), false);
    check('StateRelay.put buffers pending cars', relay.size === 2, `size=${relay.size}`);
    relay.clear();
    let sent = 0;
    const stats = relay.flush(['a', 'b'], () => {
      sent++;
    });
    check('StateRelay.clear empties pending and flush sends nothing', relay.size === 0 && sent === 0 && stats.cars === 0);
  }

  // 2. Mode transitions close prior RTCPeerConnection instances, except active manual guests during repeated manual offers
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;

    // Start in manual_sdp with an active guest + active race
    const offer1 = await m.createManualOffer();
    check('createManualOffer returns base64 SDP', offer1.length > 0 && inner.rtcPeers.size === 1);
    const guest1Entry = [...inner.rtcPeers.values()][0];
    await m.acceptManualAnswer(btoa(JSON.stringify({ type: 'answer', sdp: 'v=0\r\n' })));
    inner.activeRace = { id: 'race_manual_1' };

    // Second manual offer keeps guest1 and activeRace intact
    await m.createManualOffer();
    const guest2Entry = [...inner.rtcPeers.values()].find((e) => e !== guest1Entry)!;
    check(
      'repeated createManualOffer keeps active manual guest and running race',
      !guest1Entry.pc.closed && inner.rtcPeers.has(guest1Entry.remoteId) && inner.rtcPeers.size === 2 && inner.activeRace?.id === 'race_manual_1',
      `peers=${inner.rtcPeers.size} closed=${guest1Entry.pc.closed}`
    );

    // Third manual offer replaces unanswered guest2Entry but keeps guest1Entry
    await m.createManualOffer();
    check(
      'repeated createManualOffer closes unanswered pending manual offer while keeping active guest',
      guest2Entry.pc.closed && !guest1Entry.pc.closed && inner.rtcPeers.size === 2
    );
    const guest3Entry = [...inner.rtcPeers.values()].find((e) => e !== guest1Entry)!;

    // Seed host maps and relay buffer before switching to hostRoom
    inner.members.set('g1', { peerId: 'g1', name: 'G1', code: 'G01', color: '#fff', ready: true, isHost: false });
    inner.memberSeenMs.set('g1', clock);
    inner.lapsedMembers.set('g_old', { member: { peerId: 'g_old' }, lapsedAtMs: clock });
    inner.rejoinAnsweredMs.set('g1', clock);
    inner.aiLimits.set('g1', 4);
    inner.timedAware.add('g1');
    inner.botSends.set('bot1', {});
    inner.watchQueues.set(guest1Entry, [{ atMs: clock, ctl: '{}' }]);
    inner.p2pRelay.put('host', sampleState('host'), true);
    inner.rtts.set('g1', 42);

    // Switch to hostRoom -> closes manual guests and clears host state
    m.hostRoom('ROOM01');
    check(
      'switching manual_sdp -> hostRoom closes all prior peers and clears host state maps + relay',
      guest1Entry.pc.closed &&
        guest3Entry.pc.closed &&
        inner.rtcPeers.size === 0 &&
        inner.members.size === 0 &&
        inner.memberSeenMs.size === 0 &&
        inner.lapsedMembers.size === 0 &&
        inner.rejoinAnsweredMs.size === 0 &&
        inner.aiLimits.size === 0 &&
        inner.timedAware.size === 0 &&
        inner.botSends.size === 0 &&
        inner.watchQueues.size === 0 &&
        inner.p2pRelay.size === 0 &&
        inner.rtts.size === 0
    );

    // Add a peer in room_host, then switch to hostLocal
    const { entry: roomGuest } = await inner.answerOffer('room_guest_1', { type: 'offer', sdp: 'v=0\r\n' }, 'room_guest_1');
    m.hostLocal();
    check('switching hostRoom -> hostLocal closes prior RTCPeerConnection', roomGuest.pc.closed && inner.rtcPeers.size === 0);

    // Add a peer in local, then switch to joinRoom
    const { entry: localPeer } = await inner.answerOffer('local_guest_1', { type: 'offer', sdp: 'v=0\r\n' }, 'local_guest_1');
    m.joinRoom('ROOM02');
    check('switching hostLocal -> joinRoom closes prior RTCPeerConnection', localPeer.pc.closed && inner.rtcPeers.size === 0);

    // Add a peer, then switch to joinScheduledRace
    const { entry: joinPeer } = await inner.offerToHost('room_host', 'room_host');
    m.joinScheduledRace();
    check('switching joinRoom -> joinScheduledRace closes prior RTCPeerConnection', joinPeer.pc.closed && inner.rtcPeers.size === 0);

    // Switch back from room_host -> createManualOffer (non-manual_sdp) closes old peers
    m.hostRoom('ROOM03');
    const { entry: roomGuest2 } = await inner.answerOffer('room_guest_2', { type: 'offer', sdp: 'v=0\r\n' }, 'room_guest_2');
    await m.createManualOffer();
    check(
      'switching hostRoom -> createManualOffer closes prior room peers',
      roomGuest2.pc.closed && !inner.rtcPeers.has('room_guest_2') && inner.rtcPeers.size === 1
    );

    m.dispose();
  }

  // 3. Handshake overwrites and thrown SDP errors leave zero orphaned entries
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;

    // offerToHost overwrite closes previous peer
    const { entry: firstOffer } = await inner.offerToHost('host_1', 'c1');
    const { entry: secondOffer } = await inner.offerToHost('host_1', 'c2');
    check(
      'offerToHost closes existing entry for same remoteId before inserting new one',
      firstOffer.pc.closed && !secondOffer.pc.closed && inner.rtcPeers.get('host_1') === secondOffer
    );
    inner.closePeers();

    // offerToHost throws during createOffer / setLocalDescription
    nextPcBehavior = { failCreateOffer: true };
    let threw = false;
    try {
      await inner.offerToHost('host_err_1', 'c1');
    } catch {
      threw = true;
    }
    const errPc1 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    check('offerToHost error in createOffer closes pc and leaves rtcPeers empty', threw && errPc1.closed && inner.rtcPeers.size === 0);

    nextPcBehavior = { failSetLocal: true };
    threw = false;
    try {
      await inner.offerToHost('host_err_2', 'c2');
    } catch {
      threw = true;
    }
    const errPc2 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    check('offerToHost error in setLocalDescription closes pc and leaves rtcPeers empty', threw && errPc2.closed && inner.rtcPeers.size === 0);

    // answerOffer overwrite and error teardown
    const { entry: firstAns } = await inner.answerOffer('guest_1', { type: 'offer', sdp: 'v=0\r\n' }, 'g1');
    const { entry: secondAns } = await inner.answerOffer('guest_1', { type: 'offer', sdp: 'v=0\r\n' }, 'g1');
    check(
      'answerOffer closes existing entry for same remoteId before inserting new one',
      firstAns.pc.closed && !secondAns.pc.closed && inner.rtcPeers.get('guest_1') === secondAns
    );
    inner.closePeers();

    nextPcBehavior = { failSetRemote: true };
    threw = false;
    try {
      await inner.answerOffer('guest_err_1', { type: 'offer', sdp: 'v=0\r\n' }, 'g1');
    } catch {
      threw = true;
    }
    const errPc3 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    check('answerOffer error in setRemoteDescription closes pc and leaves rtcPeers empty', threw && errPc3.closed && inner.rtcPeers.size === 0);

    nextPcBehavior = { failCreateAnswer: true };
    threw = false;
    try {
      await inner.answerOffer('guest_err_2', { type: 'offer', sdp: 'v=0\r\n' }, 'g2');
    } catch {
      threw = true;
    }
    const errPc4 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    check('answerOffer error in createAnswer closes pc and leaves rtcPeers empty', threw && errPc4.closed && inner.rtcPeers.size === 0);

    // createManualOffer throws during createOffer
    nextPcBehavior = { failCreateOffer: true };
    threw = false;
    try {
      await m.createManualOffer();
    } catch {
      threw = true;
    }
    const errPc5 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    check(
      'createManualOffer error tears down pc, clears manualPendingPc, and leaves rtcPeers empty',
      threw && errPc5.closed && inner.manualPendingPc === null && inner.rtcPeers.size === 0
    );

    m.dispose();
  }

  // 4. Signaling WS closing/changing during await tears down newly offered/answered peers
  {
    // 4a. joinRoomServer
    onlineRoomsEnabled = true;
    const m1 = new MultiplayerSyncManager({ clock: () => clock });
    const inner1 = m1 as unknown as ManagerInternals;
    m1.joinRoom('SRV001');
    await tick();
    await tick();
    const ws1 = inner1.signalingWs!;
    const gate1 = deferred();
    nextPcBehavior = { deferCreateOffer: gate1 };
    const p1 = ws1.onmessage?.({ data: JSON.stringify({ t: 'welcome', iceServers: [] }) });
    await tick();
    const offeredPc1 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    ws1.close();
    gate1.resolve();
    await p1;
    check('joinRoomServer closes offered peer when signalingWs closes during await', offeredPc1.closed && inner1.rtcPeers.size === 0);
    m1.dispose();

    // 4b. joinRoomBroker
    onlineRoomsEnabled = false;
    const m2 = new MultiplayerSyncManager({ clock: () => clock });
    const inner2 = m2 as unknown as ManagerInternals;
    m2.joinRoom('BRK001');
    await tick();
    await tick();
    const ws2 = inner2.signalingWs!;
    const gate2 = deferred();
    nextPcBehavior = { deferCreateOffer: gate2 };
    const p2 = ws2.onmessage?.({ data: JSON.stringify({ type: 'OPEN' }) });
    await tick();
    const offeredPc2 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    inner2.signalingWs = null; // signalingWs changed during await
    gate2.resolve();
    await p2;
    check('joinRoomBroker closes offered peer when signalingWs changes during await', offeredPc2.closed && inner2.rtcPeers.size === 0);
    m2.dispose();

    // 4c. connectHostServer
    onlineRoomsEnabled = true;
    const m3 = new MultiplayerSyncManager({ clock: () => clock });
    const inner3 = m3 as unknown as ManagerInternals;
    m3.hostRoom('SRV002');
    await tick();
    await tick();
    const ws3 = inner3.signalingWs!;
    const gate3 = deferred();
    nextPcBehavior = { deferSetRemote: gate3 };
    const p3 = ws3.onmessage?.({ data: JSON.stringify({ t: 'signal', from: 'aabbccddeeff', data: { sdp: { type: 'offer', sdp: 'v=0\r\n' } } }) });
    await tick();
    const answeredPc3 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    ws3.close();
    gate3.resolve();
    await p3;
    check('connectHostServer closes answered peer when signalingWs closes during await', answeredPc3.closed && inner3.rtcPeers.size === 0);
    m3.dispose();

    // 4d. handleBrokerOffer
    onlineRoomsEnabled = false;
    const m4 = new MultiplayerSyncManager({ clock: () => clock });
    const inner4 = m4 as unknown as ManagerInternals;
    m4.hostRoom('BRK002');
    await tick();
    await tick();
    const ws4 = inner4.signalingWs!;
    const gate4 = deferred();
    nextPcBehavior = { deferSetRemote: gate4 };
    const p4 = ws4.onmessage?.({
      data: JSON.stringify({
        type: 'OFFER',
        src: 'guest_brk',
        payload: { sdp: { type: 'offer', sdp: 'v=0\r\n' }, connectionId: 'c_brk' },
      }),
    });
    await tick();
    const answeredPc4 = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1];
    ws4.close();
    gate4.resolve();
    await p4;
    check('handleBrokerOffer closes answered peer when signalingWs closes during await', answeredPc4.closed && inner4.rtcPeers.size === 0);
    m4.dispose();
  }

  // 5. Disconnected grace timer stored on WebRtcPeerEntry and cancelled on explicit teardown
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;
    const { entry } = await inner.offerToHost('grace_peer', 'c_grace');
    entry.pc.connectionState = 'disconnected';
    entry.pc.onconnectionstatechange?.();
    const hadTimer = entry.graceTimer != null;
    inner.dropUnansweredPeer('grace_peer');
    check(
      'disconnected peer stores graceTimer on entry and teardownPeerEntry cancels it',
      hadTimer && entry.graceTimer === null && entry.pc.closed && inner.rtcPeers.size === 0
    );
    m.dispose();
  }

  // 6. Race server welcome timeout retry and ws.onclose reconnect backoff clear raceKeepaliveTimer
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;
    m.raceWelcomeTimeoutMs = 15;
    m.joinScheduledRace();
    await tick();
    await tick();
    const wsFirst = inner.raceWs!;
    const hadKeepalive = inner.raceKeepaliveTimer !== null;

    // Let welcome timeout fire -> enters retry; observe raceKeepaliveTimer right when wsFirst closes (before retry opens)
    let keepaliveAtTimeoutClose: unknown = 'not-closed';
    const origClose = wsFirst.close.bind(wsFirst);
    wsFirst.close = () => {
      keepaliveAtTimeoutClose = inner.raceKeepaliveTimer;
      origClose();
    };
    const deadline = Date.now() + 500;
    while (!wsFirst.closed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    check(
      'welcome timeout retry clears raceKeepaliveTimer before next attempt',
      hadKeepalive && wsFirst.closed && keepaliveAtTimeoutClose === null
    );

    // Let retry open a second socket, welcome it, then trigger ws.onclose -> enters reconnect backoff
    m.raceWelcomeTimeoutMs = 5000;
    const wsDeadline = Date.now() + 500;
    while ((!inner.raceWs || inner.raceWs === wsFirst) && Date.now() < wsDeadline) await tick();
    const wsSecond = inner.raceWs!;
    const restartedKeepalive = inner.raceKeepaliveTimer !== null;
    wsSecond.onmessage?.({
      data: JSON.stringify({
        t: 'welcome',
        now: Date.now(),
        startsMs: Date.now() + 60_000,
        index: 1,
        race: { trackId: 'chang', vehicle: 'mtr-496r', laps: 5 },
      }),
    });
    wsSecond.onclose?.();
    check(
      'ws.onclose reconnect backoff clears raceKeepaliveTimer while waiting to reconnect',
      restartedKeepalive && inner.raceKeepaliveTimer === null
    );
    m.dispose();
  }

  // 7. becomeGuest and dispose clear p2pRelay, watchQueues, rtts, and lapsedMembers
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;
    m.hostLocal();
    const { entry } = await inner.answerOffer('spec_1', { type: 'offer', sdp: 'v=0\r\n' }, 'spec_1');
    inner.watchQueues.set(entry, [{ atMs: clock, ctl: '{}' }]);
    inner.p2pRelay.put('host', sampleState('host'), true);
    inner.rtts.set('p1', 20);
    inner.lapsedMembers.set('p2', { member: { peerId: 'p2' }, lapsedAtMs: clock });
    inner.becomeGuest();
    check(
      'becomeGuest clears p2pRelay, watchQueues, rtts, and lapsedMembers',
      inner.p2pRelay.size === 0 && inner.watchQueues.size === 0 && inner.rtts.size === 0 && inner.lapsedMembers.size === 0
    );

    // Populate again and verify dispose() clears them all
    m.hostLocal();
    const { entry: entry2 } = await inner.answerOffer('spec_2', { type: 'offer', sdp: 'v=0\r\n' }, 'spec_2');
    inner.watchQueues.set(entry2, [{ atMs: clock, ctl: '{}' }]);
    inner.p2pRelay.put('host', sampleState('host'), true);
    inner.rtts.set('p1', 25);
    inner.lapsedMembers.set('p2', { member: { peerId: 'p2' }, lapsedAtMs: clock });
    m.dispose();
    check(
      'dispose clears p2pRelay, watchQueues, rtts, and lapsedMembers',
      inner.p2pRelay.size === 0 && inner.watchQueues.size === 0 && inner.rtts.size === 0 && inner.lapsedMembers.size === 0
    );
  }

  // 8. Long-running host session bounds rtts (<= 64, deleted on drop/loss) and lapsedMembers (cap + TTL) without dropping active members
  {
    const m = new MultiplayerSyncManager({ clock: () => clock });
    const inner = m as unknown as ManagerInternals;
    m.hostLocal();

    // Flood 100 pongs -> rtts stays capped at 64
    for (let i = 0; i < 100; i++) {
      inner.handleEnvelope({ from: `peer_${i}`, ctl: { type: 'pong', t0: clock - 15, now: clock } }, null);
    }
    check('rtts stays capped at 64 entries under sustained peer churn', inner.rtts.size === 64, `size=${inner.rtts.size}`);

    // Deleting a member removes its rtts entry
    inner.rtts.set('drop_me', 30);
    inner.members.set('drop_me', { peerId: 'drop_me', name: 'Drop', code: 'DRP', color: '#fff', ready: false, isHost: false });
    inner.dropMember('drop_me');
    check('dropMember deletes peer entry from rtts', !inner.rtts.has('drop_me'));

    // Losing a peer deletes its rtts entry
    const { entry: lostEntry } = await inner.answerOffer('lost_remote', { type: 'offer', sdp: 'v=0\r\n' }, 'lost_remote');
    lostEntry.gamePeerId = 'lost_game_peer';
    inner.rtts.set('lost_game_peer', 35);
    inner.losePeer(lostEntry);
    check('losePeer deletes peer entry from rtts', !inner.rtts.has('lost_game_peer'));

    // Keep one active member while lapsing 80 transient members -> lapsedMembers capped at 64, active member untouched
    inner.members.set('active_driver', { peerId: 'active_driver', name: 'Active', code: 'ACT', color: '#0f0', ready: true, isHost: false });
    inner.memberSeenMs.set('active_driver', clock);
    for (let i = 0; i < 80; i++) {
      const id = `transient_${i}`;
      inner.members.set(id, { peerId: id, name: id, code: 'TRN', color: '#fff', ready: false, isHost: false });
      inner.memberSeenMs.set(id, clock);
      inner.lapseMember(id);
    }
    check(
      'lapsedMembers enforces max cap (64) without dropping active lobby members',
      inner.lapsedMembers.size === 64 && inner.members.has('active_driver') && !inner.lapsedMembers.has('transient_0'),
      `lapsed=${inner.lapsedMembers.size}`
    );

    // Advance clock past TTL (10+ minutes) while keeping active_driver fresh -> expired lapsedMembers evicted
    clock += 11 * 60 * 1000;
    inner.memberSeenMs.set('active_driver', clock);
    inner.tickControl(clock);
    check(
      'expired lapsedMembers are evicted during host tickControl while active members stay',
      inner.lapsedMembers.size === 0 && inner.members.has('active_driver'),
      `lapsed=${inner.lapsedMembers.size} active=${inner.members.has('active_driver')}`
    );

    m.dispose();
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
    process.exit(1);
  }
  console.log('\nAll multiplayer cleanup checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
