/**
 * Headless verification that a guest who reloads their browser tab while keeping the same peerId
 * (`keepGuestPeerId` in sessionStorage) re-anchors immediately instead of suffering a 5-second blackout,
 * while isolated out-of-order UDP packets remain rejected.
 *
 *   npx tsx scripts/verify/verify-multiplayer-guest-reload.ts
 */
import { MultiplayerSyncManager, type InterpolatedPeerState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import { encodeBundles, encodeState, stateInfoJson } from '../../src/lib/net/wire';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

type Internals = {
  takeServerStates(data: ArrayBuffer): void;
  peers: Map<
    string,
    {
      lossPct: number;
      jitterMs: number;
      lastSenderTimestampMs: number;
      lastSeq: number;
      clockRestart: {
        lastTs: number;
        lastSeq: number;
        count: number;
        firstArrivalMs: number;
        lastArrivalMs: number;
      } | null;
      predict: { primed: boolean; graceUntilMs: number };
    }
  >;
  serverInbox: Map<string, { pkt: NetworkVehiclePacket; atMs: number; merged: number }>;
};

const FRAME_MS = 1000 / 60;
const GUEST_ID = 'peer_guestreload1';

const LOCAL_PACKET: Parameters<MultiplayerSyncManager['update']>[1] = {
  driverCode: 'HST',
  teamColorHex: '#00FF00',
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
};

function makePacket(opts: {
  peerId?: string;
  timestampMs: number;
  seq?: number;
  x: number;
  vx?: number;
}): NetworkVehiclePacket {
  const vx = opts.vx ?? 40;
  return {
    peerId: opts.peerId ?? GUEST_ID,
    driverCode: 'GST',
    teamColorHex: '#FF2200',
    timestampMs: opts.timestampMs,
    ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
    pos: [opts.x, 0, 10],
    quat: [0, 0, 0, 1],
    linVel: [vx, 0, 0],
    angVel: [0, 0, 0],
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 1,
    brake: 0,
    trackS: Math.max(0, opts.x),
    speedKmh: vx * 3.6,
  };
}

const bundleOf = (pkt: NetworkVehiclePacket): ArrayBuffer => {
  const bytes = encodeState(pkt, stateInfoJson(pkt));
  return encodeBundles([bytes])[0];
};

// ---------------------------------------------------------------------------
// 1 & 2. Guest active for 300 s, reloads in 1.5 s with same peerId
//        Tested over both direct ingestPacket and takeServerStates
// ---------------------------------------------------------------------------
for (const transport of ['ingestPacket', 'takeServerStates'] as const) {
  console.log(`== 300 s active guest reloads in 1.5 s (${transport})`);
  let clock = 298_000;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;
  m.setPeerRttMs(GUEST_ID, transport === 'takeServerStates' ? 120 : 60);

  const sendIntervalMs = 50; // 20 Hz
  const tripMs = transport === 'takeServerStates' ? 60 : 30;

  const deliver = (pkt: NetworkVehiclePacket, arrivalMs: number) => {
    clock = arrivalMs;
    if (transport === 'ingestPacket') {
      m.ingestPacket(pkt, false, arrivalMs);
    } else {
      inner.takeServerStates(bundleOf(pkt));
    }
  };

  // Steady driving from 298 s to 300 s (sender clock ~300,000 ms, seq ~6000)
  let seq = 5960;
  let nextSend = 298_000;
  let lastPreReloadState: InterpolatedPeerState | undefined;
  for (let t = 298_000; t <= 300_000; t += FRAME_MS) {
    while (nextSend + tripMs <= t && nextSend <= 300_000) {
      const x = 100 + ((nextSend - 298_000) / 1000) * 40;
      deliver(makePacket({ timestampMs: nextSend, seq: seq++, x }), nextSend + tripMs);
      nextSend += sendIntervalMs;
    }
    clock = t;
    const states = m.update(t, LOCAL_PACKET);
    lastPreReloadState = states.find((s) => s.peerId === GUEST_ID);
  }

  check(
    `${transport}: guest is active and contactReady before reload`,
    lastPreReloadState !== undefined && lastPreReloadState.contactReady === true && !lastPreReloadState.stale,
    `posX=${lastPreReloadState?.position.x.toFixed(1)}, lastSenderTs=${inner.peers.get(GUEST_ID)?.lastSenderTimestampMs}`
  );

  // 1.5 s reload gap (300,000 -> 301,500): no packets from guest, receiver keeps stepping frames
  for (let t = 300_000 + FRAME_MS; t < 301_500; t += FRAME_MS) {
    clock = t;
    m.update(t, LOCAL_PACKET);
  }

  // Guest tab reloaded at 301,500: sender clock restarts at 50 ms, seq restarts at 0, new position x = 500
  const reloadStartMs = 301_500;
  let newSeq = 0;
  let newSenderTs = 50;
  let nextPostSend = reloadStartMs;
  let recoveredAtMs: number | null = null;
  let sawGraceOnRecovery = false;
  let contactRestoredAtMs: number | null = null;
  let blackoutFrames = 0;

  for (let t = reloadStartMs; t <= reloadStartMs + 2500; t += FRAME_MS) {
    while (nextPostSend + tripMs <= t) {
      const elapsedS = (nextPostSend - reloadStartMs) / 1000;
      const x = 500 + elapsedS * 40;
      deliver(makePacket({ timestampMs: newSenderTs, seq: newSeq++, x }), nextPostSend + tripMs);
      newSenderTs += sendIntervalMs;
      nextPostSend += sendIntervalMs;
    }
    clock = t;
    const states = m.update(t, LOCAL_PACKET);
    const st = states.find((s) => s.peerId === GUEST_ID);
    const buf = inner.peers.get(GUEST_ID);

    if (recoveredAtMs === null && buf && buf.lastSenderTimestampMs < 5000 && st && !st.stale) {
      recoveredAtMs = t;
      // On the recovery frame, predictPeer must apply PREDICT_GRACE_MS contact grace
      sawGraceOnRecovery = st.contactReady === false && buf.predict.graceUntilMs > t;
    }
    if (recoveredAtMs !== null) {
      if (!st || st.stale) blackoutFrames++;
      if (contactRestoredAtMs === null && st && st.contactReady === true) {
        contactRestoredAtMs = t;
      }
    }
  }

  const recoveryLatencyMs = recoveredAtMs !== null ? recoveredAtMs - (reloadStartMs + tripMs) : Infinity;
  const endBuf = inner.peers.get(GUEST_ID);
  check(
    `${transport}: re-anchors within 200 ms of first post-reload packet`,
    recoveredAtMs !== null && recoveryLatencyMs <= 200,
    `recoveryLatencyMs=${recoveryLatencyMs.toFixed(1)} ms`
  );
  check(
    `${transport}: no 5-second blackout after recovery`,
    blackoutFrames === 0 && endBuf !== undefined && endBuf.lastSenderTimestampMs < 5000,
    `blackoutFrames=${blackoutFrames}, lastSenderTs=${endBuf?.lastSenderTimestampMs}`
  );
  check(
    `${transport}: predictPeer applies clean contact grace on re-anchor and restores contact`,
    sawGraceOnRecovery && contactRestoredAtMs !== null && contactRestoredAtMs > (recoveredAtMs ?? 0),
    `sawGrace=${sawGraceOnRecovery}, contactRestoredAfter=${contactRestoredAtMs !== null && recoveredAtMs !== null ? (contactRestoredAtMs - recoveredAtMs).toFixed(0) : 'never'} ms`
  );
  check(
    `${transport}: lossPct stays 0% and jitter low after re-anchor`,
    endBuf !== undefined && endBuf.lossPct === 0 && endBuf.jitterMs < 20,
    `lossPct=${endBuf?.lossPct}, jitterMs=${endBuf?.jitterMs.toFixed(2)}`
  );

  m.dispose();
}

// ---------------------------------------------------------------------------
// 3. Single-frame reload overlap in takeServerStates
// ---------------------------------------------------------------------------
{
  console.log('== Single-frame reload overlap in takeServerStates');
  let clock = 300_000;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;
  m.setPeerRttMs(GUEST_ID, 80);

  // Establish guest at t = 300,000, seq = 6000
  inner.takeServerStates(bundleOf(makePacket({ timestampMs: 299_950, seq: 5999, x: 100 })));
  m.update(clock, LOCAL_PACKET);
  clock += 50;
  inner.takeServerStates(bundleOf(makePacket({ timestampMs: 300_000, seq: 6000, x: 102 })));
  m.update(clock, LOCAL_PACKET);

  // Next frame receives BOTH a late old-timeline packet AND the first post-reload packet in the same frame
  clock += 50;
  inner.takeServerStates(bundleOf(makePacket({ timestampMs: 300_050, seq: 6001, x: 104 })));
  inner.takeServerStates(bundleOf(makePacket({ timestampMs: 50, seq: 0, x: 500 })));
  const queued = inner.serverInbox.get(GUEST_ID);
  check(
    'takeServerStates replaces queued old-timeline packet on reload overlap',
    queued !== undefined && queued.pkt.timestampMs === 50 && queued.pkt.seq === 0 && queued.merged === 0,
    `queuedTs=${queued?.pkt.timestampMs}, queuedSeq=${queued?.pkt.seq}, merged=${queued?.merged}`
  );

  // Drain frame 1 (records clockRestart candidate #1), then frame 2 confirms restart
  m.update(clock, LOCAL_PACKET);
  clock += 50;
  inner.takeServerStates(bundleOf(makePacket({ timestampMs: 100, seq: 1, x: 502 })));
  m.update(clock, LOCAL_PACKET);
  const buf = inner.peers.get(GUEST_ID);
  check(
    'single-frame overlap confirms restart on the next packet',
    buf !== undefined && buf.lastSenderTimestampMs === 100 && buf.lastSeq === 1,
    `lastSenderTs=${buf?.lastSenderTimestampMs}, lastSeq=${buf?.lastSeq}`
  );
  m.dispose();
}

// ---------------------------------------------------------------------------
// 4. Short-session reload (< CLOCK_OFFSET_SNAP_MS) recovers via seq reset
// ---------------------------------------------------------------------------
{
  console.log('== Short-session reload (< 250 ms) recovers via seq reset');
  let clock = 1000;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;
  m.setPeerRttMs(GUEST_ID, 40);

  for (let i = 0; i < 10; i++) {
    clock = 1000 + i * 16;
    m.ingestPacket(makePacket({ timestampMs: 10 + i * 16, seq: i, x: 10 + i }), false, clock);
    m.update(clock, LOCAL_PACKET);
  }
  // lastSenderTimestampMs is 154 (< 250 ms), lastSeq is 9
  clock += 50;
  m.ingestPacket(makePacket({ timestampMs: 16, seq: 0, x: 500 }), false, clock);
  m.update(clock, LOCAL_PACKET);
  clock += 16;
  m.ingestPacket(makePacket({ timestampMs: 32, seq: 1, x: 501 }), false, clock);
  m.update(clock, LOCAL_PACKET);

  const buf = inner.peers.get(GUEST_ID);
  check(
    'short-session reload (< CLOCK_OFFSET_SNAP_MS) re-anchors via seq reset',
    buf !== undefined && buf.lastSenderTimestampMs === 32 && buf.lastSeq === 1,
    `lastSenderTs=${buf?.lastSenderTimestampMs}, lastSeq=${buf?.lastSeq}`
  );
  m.dispose();
}

// ---------------------------------------------------------------------------
// 5. Clock restart without seq requires 3 consecutive increasing packets
// ---------------------------------------------------------------------------
{
  console.log('== Clock restart without seq requires 3 consecutive packets');
  let clock = 300_000;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;

  m.ingestPacket(makePacket({ timestampMs: 299_950, x: 100 }), false, clock);
  m.update(clock, LOCAL_PACKET);
  clock += 50;
  m.ingestPacket(makePacket({ timestampMs: 300_000, x: 102 }), false, clock);
  m.update(clock, LOCAL_PACKET);

  // Packet 1 and 2 on new timeline (no seq): should not reset yet
  clock += 50;
  m.ingestPacket(makePacket({ timestampMs: 50, x: 500 }), false, clock);
  clock += 50;
  m.ingestPacket(makePacket({ timestampMs: 100, x: 502 }), false, clock);
  const beforeThird = inner.peers.get(GUEST_ID)?.lastSenderTimestampMs;

  // Packet 3 on new timeline (no seq): confirms restart
  clock += 50;
  m.ingestPacket(makePacket({ timestampMs: 150, x: 504 }), false, clock);
  const afterThird = inner.peers.get(GUEST_ID)?.lastSenderTimestampMs;

  check(
    'without seq: 2 packets do not reset, 3rd consecutive increasing packet confirms',
    beforeThird === 300_000 && afterThird === 150,
    `after2=${beforeThird}, after3=${afterThird}`
  );
  m.dispose();
}

// ---------------------------------------------------------------------------
// 6. Isolated out-of-order UDP packets remain rejected
// ---------------------------------------------------------------------------
{
  console.log('== Isolated out-of-order UDP packets remain rejected');
  let clock = 299_000;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;
  m.setPeerRttMs(GUEST_ID, 40);

  let seq = 17940;
  for (let t = 299_000; t <= 300_000; t += 20) {
    clock = t;
    m.ingestPacket(makePacket({ timestampMs: t, seq: seq++, x: 100 + ((t - 299_000) / 1000) * 40 }), false, clock);
    m.update(clock, LOCAL_PACKET);
  }

  // Inject an isolated delayed UDP packet (older timestamp and lower seq)
  clock = 300_010;
  m.ingestPacket(makePacket({ timestampMs: 299_500, seq: 17960, x: 120 }), false, clock);
  const afterOoo = inner.peers.get(GUEST_ID)!;
  check(
    'isolated out-of-order packet is dropped without regressing lastSenderTimestampMs',
    afterOoo.lastSenderTimestampMs === 300_000 && afterOoo.predict.primed === true,
    `lastSenderTs=${afterOoo.lastSenderTimestampMs}, primed=${afterOoo.predict.primed}`
  );

  // Next normal packet clears clockRestart candidate and preserves contactReady
  clock = 300_020;
  m.ingestPacket(makePacket({ timestampMs: 300_020, seq: seq++, x: 140.8 }), false, clock);
  const states1 = m.update(clock, LOCAL_PACKET);
  const st1 = states1.find((s) => s.peerId === GUEST_ID);
  check(
    'normal packet after out-of-order packet clears candidate and keeps contactReady',
    afterOoo.clockRestart === null && st1?.contactReady === true && afterOoo.lastSenderTimestampMs === 300_020,
    `clockRestart=${JSON.stringify(afterOoo.clockRestart)}, contactReady=${st1?.contactReady}`
  );

  // Inject two out-of-order packets with DECREASING timestamps: must not trigger a reset
  clock = 300_030;
  m.ingestPacket(makePacket({ timestampMs: 299_400, seq: 17955, x: 116 }), false, clock);
  clock = 300_035;
  m.ingestPacket(makePacket({ timestampMs: 299_300, seq: 17950, x: 112 }), false, clock);
  check(
    'non-increasing out-of-order burst does not trigger clock restart',
    afterOoo.lastSenderTimestampMs === 300_020 && afterOoo.clockRestart === null,
    `lastSenderTs=${afterOoo.lastSenderTimestampMs}, clockRestart=${JSON.stringify(afterOoo.clockRestart)}`
  );

  // Inject an increasing stall burst with high seq (like a 0.6 s stall releasing held packets): must not reset
  clock = 300_050;
  m.ingestPacket(makePacket({ timestampMs: 299_500, seq: 17960, x: 120 }), false, clock);
  clock = 300_070;
  m.ingestPacket(makePacket({ timestampMs: 299_600, seq: 17965, x: 124 }), false, clock);
  clock = 300_090;
  m.ingestPacket(makePacket({ timestampMs: 299_700, seq: 17970, x: 128 }), false, clock);
  check(
    'increasing high-seq stall burst does not trigger clock restart',
    afterOoo.lastSenderTimestampMs === 300_020 && afterOoo.clockRestart === null,
    `lastSenderTs=${afterOoo.lastSenderTimestampMs}, clockRestart=${JSON.stringify(afterOoo.clockRestart)}`
  );

  m.dispose();
}

// ---------------------------------------------------------------------------
// 7. Early-session stall burst arriving within 5 ms does not trigger reset
// ---------------------------------------------------------------------------
{
  console.log('== Early-session stall burst arriving within 5 ms does not trigger reset');
  let clock = 1800;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;

  // Establish early session at ts = 800, seq = 48 (within CLOCK_RESTART_MAX_SEQ)
  m.ingestPacket(makePacket({ timestampMs: 800, seq: 48, x: 32 }), false, clock);
  m.update(clock, LOCAL_PACKET);

  // Delayed packets from a 0.6 s stall arrive in a 4 ms burst in increasing order
  clock = 1801;
  m.ingestPacket(makePacket({ timestampMs: 250, seq: 15, x: 10 }), false, clock);
  clock = 1803;
  m.ingestPacket(makePacket({ timestampMs: 300, seq: 18, x: 12 }), false, clock);
  clock = 1805;
  m.ingestPacket(makePacket({ timestampMs: 350, seq: 21, x: 14 }), false, clock);

  const buf = inner.peers.get(GUEST_ID)!;
  check(
    'early-session sub-10ms stall burst does not trigger clock restart',
    buf.lastSenderTimestampMs === 800 && buf.lastSeq === 48,
    `lastSenderTs=${buf.lastSenderTimestampMs}, lastSeq=${buf.lastSeq}`
  );
  m.dispose();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nAll guest-reload checks passed.');
