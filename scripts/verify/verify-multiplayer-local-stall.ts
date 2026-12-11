/**
 * Headless checks that a local stall (a long frame on a slow machine, a frozen tab) never ghosts the other cars, while
 * a car that truly goes quiet or loses packets still is (discussion #378).
 *
 *   npx tsx scripts/verify/verify-multiplayer-local-stall.ts
 *
 * One MultiplayerSyncManager on a stood-in clock takes the other cars' states through its real receive paths: the
 * server's 20 Hz bundles (`takeServerStates`: scheduled races, and rooms past 8 cars) and a room host's 60 Hz WebRTC
 * packets (`takePeerState`). The page runs 60 fps frames, then stands still for 1.5 s at several points of the 5 s
 * packet-loss window. What arrived meanwhile waited in the page's queue: it is taken in either before the first frame
 * after the stall or just after it (the browser decides which), and the cars are watched for 12 s after it.
 *
 *  1. Healthy cars after a stall: never stale, never desync, and touchable from the first frame that has a packet
 *     from after the stall (so at most the stall's own last frame, when the queue runs after it); placed where they are
 *  2. Frame drops (12 fps, no stall): the server's packets merged per frame are no packet loss
 *  3. Controls: a car that stops sending as the stall starts is stale STALE_GHOST_MS after the page runs again, one
 *     that stops with no stall exactly as before, and a car with 30 % real loss still goes desync
 */
import { MultiplayerSyncManager, type InterpolatedPeerState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import { encodeBundles, encodeState, stateInfoJson } from '../../src/lib/net/wire';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

/** The manager's receive paths and per-car statistics, as the transports reach them */
type Internals = {
  takeServerStates(data: ArrayBuffer): void;
  takePeerState(remoteId: string, bytes: Uint8Array): void;
  peers: Map<string, { lossPct: number; jitterMs: number }>;
};

type Transport = 'server' | 'p2p';
/** When the queue that built up in a stall runs: before the first frame after it, or after that frame */
type Order = 'queue-first' | 'frame-first';

const FRAME_MS = 1000 / 60;
const STALL_MS = 1500;
const STALE_GHOST_MS = 500;
const WATCH_AFTER_MS = 12_000;
/** Each car on a 300 m circle at 60 m/s, a third of a lap apart */
const RADIUS_M = 300;
const SPEED_MS = 60;
const YAW_RATE = SPEED_MS / RADIUS_M;

function truePose(index: number, t: number): { pos: [number, number, number]; vel: [number, number, number]; yaw: number } {
  const a = (YAW_RATE * t) / 1000 + (index * 2 * Math.PI) / 3;
  return {
    pos: [RADIUS_M * Math.sin(a), 0, RADIUS_M * (1 - Math.cos(a))],
    vel: [SPEED_MS * Math.cos(a), 0, SPEED_MS * Math.sin(a)],
    yaw: -a,
  };
}

function packetOf(id: string, index: number, t: number, seq: number): NetworkVehiclePacket {
  const { pos, vel, yaw } = truePose(index, t);
  return {
    peerId: id,
    driverCode: id.slice(-3).toUpperCase(),
    teamColorHex: '#FF0000',
    timestampMs: t,
    seq,
    pos,
    quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
    linVel: vel,
    // + turning right on the wire
    angVel: [0, -YAW_RATE, 0],
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 1,
    brake: 0,
    trackS: (SPEED_MS * t) / 1000,
    speedKmh: SPEED_MS * 3.6,
  };
}
const bytesOf = (p: NetworkVehiclePacket) => encodeState(p, stateInfoJson(p));

interface Car {
  id: string;
  /** Stops sending at this time (ms) */
  stopsAtMs?: number;
  /** Share of its packets lost on the way (0..1) */
  loss?: number;
}

interface Scenario {
  transport: Transport;
  order: Order;
  cars: Car[];
  /** The page stands still from here for STALL_MS (ms); none: no stall */
  stallAtMs?: number;
  frameMs?: number;
  endMs: number;
}

interface FrameView {
  atMs: number;
  /** A frame that ran after the stall */
  afterStall: boolean;
  /** The stall's last frame, which ran before the queue that built up in it (frame-first) */
  resumeFrame: boolean;
  peers: Map<string, InterpolatedPeerState & { errM: number }>;
}

/** Runs a scenario: what each frame drew of each car (copied), and the manager's statistics at the end */
function run(s: Scenario): { frames: FrameView[]; stats: Internals['peers'] } {
  let clock = 0;
  const m = new MultiplayerSyncManager({ clock: () => clock });
  const inner = m as unknown as Internals;
  // The fastest trip each way: 80 ms car to server to page (the server's tick waits a packet 40 ms here), 40 ms host
  // to page
  for (const c of s.cars) m.setPeerRttMs(c.id, s.transport === 'server' ? 160 : 80);
  const local = { driverCode: 'TST', teamColorHex: '#00FF00', pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 0, trackS: 0, speedKmh: 0 } as Parameters<typeof m.update>[1];

  // Every message the page will receive, in arrival order: what the network delivers is fixed in advance
  let seed = 11;
  const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const deliveries: { atMs: number; take: () => void }[] = [];
  const sendHz = s.transport === 'server' ? 20 : 60;
  const seqs = new Map<string, number>();
  if (s.transport === 'p2p') {
    for (const [i, c] of s.cars.entries()) {
      for (let t = 0; t < s.endMs; t += 1000 / sendHz) {
        if (c.stopsAtMs !== undefined && t >= c.stopsAtMs) break;
        const seq = (seqs.get(c.id) ?? 0) + 1;
        seqs.set(c.id, seq);
        if (c.loss && rng() < c.loss) continue;
        const bytes = new Uint8Array(bytesOf(packetOf(c.id, i, t, seq)));
        deliveries.push({ atMs: t + 40 + rng() * 6, take: () => inner.takePeerState('host', bytes) });
      }
    }
  } else {
    // Each car's packet reaches the server 20 ms after it leaves; the server's 20 Hz tick sends everyone one bundle of
    // each car's newest since the last tick, which reaches this page 20 ms later
    const newest = new Map<string, NetworkVehiclePacket>();
    const pending: { atMs: number; car: Car; pkt: NetworkVehiclePacket }[] = [];
    for (const [i, c] of s.cars.entries()) {
      for (let t = 0; t < s.endMs; t += 1000 / sendHz) {
        if (c.stopsAtMs !== undefined && t >= c.stopsAtMs) break;
        const seq = (seqs.get(c.id) ?? 0) + 1;
        seqs.set(c.id, seq);
        if (c.loss && rng() < c.loss) continue;
        pending.push({ atMs: t + 20 + rng() * 4, car: c, pkt: packetOf(c.id, i, t, seq) });
      }
    }
    pending.sort((a, b) => a.atMs - b.atMs);
    let k = 0;
    for (let tick = 10; tick < s.endMs; tick += 50) {
      while (k < pending.length && pending[k].atMs <= tick) newest.set(pending[k].car.id, pending[k++].pkt);
      if (newest.size === 0) continue;
      const bundles = encodeBundles([...newest.values()].map(bytesOf));
      newest.clear();
      for (const b of bundles) deliveries.push({ atMs: tick + 20 + rng() * 8, take: () => inner.takeServerStates(b) });
    }
  }
  deliveries.sort((a, b) => a.atMs - b.atMs);

  const frameMs = s.frameMs ?? FRAME_MS;
  const stallFrom = s.stallAtMs ?? Infinity;
  const stallTo = stallFrom + STALL_MS;
  const frames: FrameView[] = [];
  let d = 0;
  let sawStall = false;
  for (let t = 0; t < s.endMs; t += frameMs) {
    if (t > stallFrom && t < stallTo) {
      sawStall = true;
      continue;
    }
    const resume = sawStall && frames.every((f) => !f.afterStall);
    // What came while the page stood still waits for it, then runs when the page does
    const flush = () => {
      while (d < deliveries.length && deliveries[d].atMs <= t) {
        clock = resume ? t : deliveries[d].atMs;
        deliveries[d++].take();
      }
    };
    if (!(resume && s.order === 'frame-first')) flush();
    clock = t;
    const drawn = m.update(t, local);
    const view: FrameView = { atMs: t, afterStall: sawStall, resumeFrame: resume && s.order === 'frame-first', peers: new Map() };
    for (const p of drawn) {
      const i = s.cars.findIndex((c) => c.id === p.peerId);
      const truth = truePose(i, t).pos;
      const errM = Math.hypot(p.position.x - truth[0], p.position.z - truth[2]);
      view.peers.set(p.peerId, { ...p, errM });
    }
    frames.push(view);
    if (resume && s.order === 'frame-first') flush();
  }
  m.dispose();
  return { frames, stats: inner.peers };
}

const HEALTHY: Car[] = [{ id: 'peer_near' }, { id: 'peer_mid' }, { id: 'peer_far' }];

// ---------------------------------------------------------------------------
// 1. Healthy cars after a stall
// ---------------------------------------------------------------------------
console.log('== Healthy cars after a 1.5 s local stall');
for (const transport of ['server', 'p2p'] as const) {
  for (const order of ['queue-first', 'frame-first'] as const) {
    // Early in the loss window, across its turn, and late in the next one
    for (const stallAtMs of [2500, 4200, 6900]) {
      const { frames } = run({ transport, order, cars: HEALTHY, stallAtMs, endMs: stallAtMs + STALL_MS + WATCH_AFTER_MS });
      const after = frames.filter((f) => f.afterStall);
      // How close the link draws the cars before the stall (from 1 s in: each car's first moments are a grace)
      let steadyErrM = 0;
      for (const f of frames) {
        if (f.afterStall || f.atMs < 1000) continue;
        for (const p of f.peers.values()) if (p.contactReady !== false) steadyErrM = Math.max(steadyErrM, p.errM);
      }
      let missing = 0;
      let stale = 0;
      let desync = 0;
      let untouchable = 0;
      let untouchableResume = 0;
      let worstErrM = 0;
      for (const f of after) {
        for (const c of HEALTHY) {
          const p = f.peers.get(c.id);
          if (!p) {
            missing++;
            continue;
          }
          if (p.stale) stale++;
          if (p.desync) desync++;
          if (p.contactReady === false) {
            if (f.resumeFrame) untouchableResume++;
            else untouchable++;
          } else worstErrM = Math.max(worstErrM, p.errM);
        }
      }
      const tag = `${transport} ${order}, stall at ${(stallAtMs / 1000).toFixed(1)} s`;
      check(
        `${tag}: no car stale, desync or untouchable after it`,
        missing === 0 && stale === 0 && desync === 0 && untouchable === 0,
        `${after.length} frames: missing ${missing}, stale ${stale}, desync ${desync}, untouchable ${untouchable}`
      );
      // The stall's last frame may run before the queue: its pose is then a guess, and kept untouched for that frame
      check(
        `${tag}: untouchable at most on the stall's own last frame`,
        untouchableResume <= (order === 'frame-first' ? HEALTHY.length : 0),
        `${untouchableResume} car-frames`
      );
      check(
        `${tag}: touched where it is, as closely as before the stall`,
        // (a prediction good to a decimetre or two: the 12 s watched after it see a little more than the seconds before)
        worstErrM <= steadyErrM + 0.25,
        `worst ${worstErrM.toFixed(2)} m from the true car (${steadyErrM.toFixed(2)} m before)`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Frame drops
// ---------------------------------------------------------------------------
console.log('\n== Frame drops: 12 fps, no stall');
{
  const { frames, stats } = run({ transport: 'server', order: 'queue-first', cars: HEALTHY, frameMs: 1000 / 12, endMs: 16_000 });
  let desync = 0;
  for (const f of frames) if (f.atMs > 1000) for (const p of f.peers.values()) if (p.desync) desync++;
  const loss = Math.max(...[...stats.values()].map((b) => b.lossPct));
  check('merged packets of a slow frame are no packet loss', desync === 0 && loss < 5, `desync ${desync} car-frames, loss up to ${loss} %`);
}

// ---------------------------------------------------------------------------
// 3. Controls
// ---------------------------------------------------------------------------
console.log('\n== Controls');
for (const transport of ['server', 'p2p'] as const) {
  for (const order of ['queue-first', 'frame-first'] as const) {
    // A car that stops sending just as the page stalls: nothing of it waits in the queue
    const stallAtMs = 4200;
    const resumeMs = stallAtMs + STALL_MS;
    const cars: Car[] = [{ id: 'peer_near' }, { id: 'peer_gone', stopsAtMs: stallAtMs - 50 }];
    const { frames } = run({ transport, order, cars, stallAtMs, endMs: resumeMs + 3000 });
    const gone = frames.filter((f) => f.afterStall).map((f) => ({ atMs: f.atMs, p: f.peers.get('peer_gone') }));
    const touchable = gone.filter((g) => g.p && g.p.contactReady !== false).length;
    const staleBy = resumeMs + STALE_GHOST_MS + 2 * FRAME_MS;
    const notStaleLate = gone.filter((g) => g.atMs >= staleBy && g.p && !g.p.stale).length;
    check(
      `${transport} ${order}: a car gone quiet in the stall is stale ${STALE_GHOST_MS} ms after it, never touched`,
      touchable === 0 && notStaleLate === 0,
      `touchable ${touchable} frames, not stale ${notStaleLate} frames past ${STALE_GHOST_MS} ms`
    );
  }
}
for (const transport of ['server', 'p2p'] as const) {
  // No stall: a car that stops is stale STALE_GHOST_MS after its last packet arrives, as before
  const stopsAtMs = 4000;
  const { frames } = run({ transport, order: 'queue-first', cars: [{ id: 'peer_gone', stopsAtMs }], endMs: 7000 });
  const firstStale = frames.find((f) => f.atMs > stopsAtMs && f.peers.get('peer_gone')?.stale)?.atMs ?? Infinity;
  // Its last packet left before stopsAtMs and arrived up to ~100 ms later (the server's tick and trip)
  const lastArrival = stopsAtMs - 1000 / (transport === 'server' ? 20 : 60) + (transport === 'server' ? 100 : 46);
  check(
    `${transport}: with no stall a car gone quiet is stale ${STALE_GHOST_MS} ms after its last packet, as before`,
    firstStale >= stopsAtMs + STALE_GHOST_MS - 100 && firstStale <= lastArrival + STALE_GHOST_MS + 2 * FRAME_MS,
    `stale ${(firstStale - stopsAtMs).toFixed(0)} ms after it stopped`
  );
}
for (const stallAtMs of [undefined, 4200]) {
  // Real loss on the way to the server is still loss, with merged packets counted as received
  const cars: Car[] = [{ id: 'peer_near' }, { id: 'peer_lossy', loss: 0.3 }];
  const { frames, stats } = run({ transport: 'server', order: 'queue-first', cars, stallAtMs, endMs: 16_000 });
  const lossyDesync = frames.filter((f) => f.atMs > 11_000 && f.peers.get('peer_lossy')?.desync).length;
  const lateFrames = frames.filter((f) => f.atMs > 11_000).length;
  const nearDesync = frames.filter((f) => f.peers.get('peer_near')?.desync).length;
  check(
    `server, ${stallAtMs === undefined ? 'no stall' : 'a stall'}: a car with 30 % real loss still goes desync, a healthy one never`,
    lossyDesync === lateFrames && nearDesync === 0,
    `lossy: loss ${stats.get('peer_lossy')?.lossPct} %, desync ${lossyDesync}/${lateFrames} frames past 11 s; healthy: desync ${nearDesync}`
  );
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll local stall checks passed.');
if (failures.length) process.exit(1);
