/**
 * A private room's free-roam traffic (src/lib/traffic/room-*.ts, src/lib/net/traffic-codec.ts): the packets there and
 * back and what they refuse, two or more games in one room over stand-in WebRTC channels with delay, loss and late
 * packets (the real sync manager, the real host and guest), where the guests see the cars, cars coming and going out of
 * everybody's sight, a guest's hit, a host that is lost, an older game in the room, and the player alone unchanged.
 * The tests that need streets far apart run when this computer has Town13's files.
 *
 *   npx tsx scripts/verify/verify-free-roam-room-traffic.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { decodeTraffic, encodeTraffic, MAX_TRAFFIC_BYTES, sanitizeCityHit, TRAFFIC_MAGIC, type TrafficContent, wireId } from "../../src/lib/net/traffic-codec";
import { decodeState, isBundle, sanitizeControl, sanitizeLobbySettings, StateInfoMemory, stateInfoJson, statePacketsOf, encodeState } from "../../src/lib/net/wire";
import type { StatePacketFields } from "../../src/lib/net/state-codec";
import { MultiplayerSyncManager } from "../../src/lib/sim/multiplayer-sync";
import { BLINK_LEFT, DRIVES, STRUCK, type TrafficCar, type TrafficModel } from "../../src/lib/traffic/car";
import { putDent } from "../../src/lib/traffic/dents";
import { setLightsAhead } from "../../src/lib/traffic/lights";
import { CROSSES, MERGES, parseTraffic, PARTS, type TrafficJson, type TrafficNet } from "../../src/lib/traffic/net";
import { TrafficPlay } from "../../src/lib/traffic/play";
import { RoomTraffic } from "../../src/lib/traffic/room-traffic";
import { STEP_S } from "../../src/lib/traffic/state";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

// --- The same small city as verify-free-roam-traffic.ts makes ---
const MODELS: TrafficModel[] = [
  { id: "small", kind: "car", length: 4.2, width: 1.78, height: 1.45, wheelbase: 2.6, wheelRadius: 0.31 },
  { id: "large", kind: "car", length: 4.8, width: 1.9, height: 1.7, wheelbase: 2.8, wheelRadius: 0.36 },
  { id: "taxi", kind: "taxi", length: 4.9, width: 1.85, height: 1.5, wheelbase: 2.9, wheelRadius: 0.33 },
  { id: "van", kind: "van", length: 5.6, width: 2, height: 2.3, wheelbase: 3.4, wheelRadius: 0.35 },
  { id: "truck", kind: "truck", length: 7.4, width: 2.4, height: 3.1, wheelbase: 4.2, wheelRadius: 0.45 },
];
/** (the small city's corners are too tight for one) */
const BUS: TrafficModel = { id: "bus", kind: "bus", length: 11.5, width: 2.55, height: 3.1, wheelbase: 5.9, wheelRadius: 0.48 };

// --- A small city: three streets each way, lights where the middle ones meet, a stop sign at every side street, two
// lanes a side on the one in the middle, cars parked at the kerbs and a building in every block ----------------------
type P = [x: number, z: number];
const BLOCK_M = 130;
const MOUTH_M = 12;
const HALF_LANE_M = 1.75;

interface MadeWay {
  points: P[];
  from: number;
  to: number;
  turn: number;
  heading: number;
  control?: [number, number] | 1;
}

function madeUpCity(): TrafficJson {
  const lanes: TrafficJson["lanes"] = [];
  const paths: P[][] = [];
  const put = (points: P[], speed: number, more: Partial<TrafficJson["lanes"][number]>): number => {
    const cm = points.map(([x, z]) => [Math.round(x * 100), Math.round(z * 100)]);
    lanes.push({ p: cm.flatMap(([x, z], i) => (i ? [x - cm[i - 1][0], 0, z - cm[i - 1][1]] : [x, 0, z])), v: speed, n: [], ...more });
    paths.push(points);
    return lanes.length - 1;
  };
  // The streets: [from node, to node, lanes a side]
  const node = (i: number, k: number) => i * 3 + k;
  const at = (n: number): P => [Math.floor(n / 3) * BLOCK_M, (n % 3) * BLOCK_M];
  const arriving = new Map<number, { lane: number; dir: P; index: number; of: number }[]>();
  const leaving = new Map<number, { lane: number; dir: P; index: number; of: number }[]>();
  const street = (a: number, b: number, many: number) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      const [p, q] = [at(from), at(to)];
      const dir: P = [Math.sign(q[0] - p[0]), Math.sign(q[1] - p[1])];
      const right: P = [-dir[1], dir[0]];
      const first = lanes.length;
      for (let l = 0; l < many; l++) {
        const off = HALF_LANE_M * (2 * l + 1);
        const end = (n: P, sign: number): P => [n[0] + dir[0] * sign * MOUTH_M + right[0] * off, n[1] + dir[1] * sign * MOUTH_M + right[1] * off];
        const kerb = HALF_LANE_M * 2 * many + 2.5;
        const lane = put([end(p, 1), end(q, -1)], 14, { w: [off + kerb, kerb - off], ...(l > 0 ? { l: first + l - 1 } : {}), ...(l < many - 1 ? { r: first + l + 1 } : {}) });
        (leaving.get(from) ?? leaving.set(from, []).get(from)!).push({ lane, dir, index: l, of: many });
        (arriving.get(to) ?? arriving.set(to, []).get(to)!).push({ lane, dir, index: l, of: many });
      }
    }
  };
  for (let i = 0; i < 3; i++) for (let k = 0; k < 2; k++) street(node(i, k), node(i, k + 1), 1);
  for (let k = 0; k < 3; k++) for (let i = 0; i < 2; i++) street(node(i, k), node(i + 1, k), k === 1 ? 2 : 1);
  // The junctions
  for (let n = 0; n < 9; n++) {
    const ways: (MadeWay & { id: number })[] = [];
    const arms = leaving.get(n)!;
    for (const a of arriving.get(n)!) {
      for (const b of leaving.get(n)!) {
        const cross = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
        const turn = Math.sign(cross);
        if (turn === 0 && a.dir[0] !== b.dir[0]) continue;
        if (turn === 0 && a.dir[1] !== b.dir[1]) continue;
        // (the left lane goes straight or left, the right one straight or right, each into its own lane)
        if (turn === 0 && a.index !== b.index) continue;
        if (turn < 0 && (a.index !== 0 || b.index !== 0)) continue;
        if (turn > 0 && (a.index !== a.of - 1 || b.index !== b.of - 1)) continue;
        const p = paths[a.lane][1];
        const q = paths[b.lane][0];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]) * (turn ? 0.4 : 0.33);
        const points: P[] = Array.from({ length: turn ? 25 : 2 }, (_, i, m = turn ? 24 : 1) => {
          const t = i / m;
          const [u, v, w, x] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
          return [u * p[0] + v * (p[0] + a.dir[0] * d) + w * (q[0] - b.dir[0] * d) + x * q[0], u * p[1] + v * (p[1] + a.dir[1] * d) + w * (q[1] - b.dir[1] * d) + x * q[1]];
        });
        const straightOn = arms.some((o) => o.dir[0] === a.dir[0] && o.dir[1] === a.dir[1]);
        const four = new Set(arms.map((o) => o.dir.join())).size === 4;
        const three = new Set(arms.map((o) => o.dir.join())).size === 3;
        const control = four ? ([n, a.dir[0] !== 0 ? 0 : 1] as [number, number]) : three && !straightOn ? (1 as const) : undefined;
        const id = put(points, 14, { n: [b.lane], j: n, ...(turn ? { t: turn as -1 | 1 } : {}), ...(control ? { c: control } : {}) });
        lanes[a.lane].n.push(id);
        ways.push({ id, points, from: a.lane, to: b.lane, turn, heading: Math.atan2(a.dir[1], a.dir[0]), control });
      }
    }
    for (const a of ways) for (const b of ways) if (a.id < b.id) for (const c of meets(a, b)) (lanes[a.id].x ??= []).push([b.id, ...c]);
  }
  // Parking spaces along every street, and a building in every block
  const rows: number[][] = [];
  for (let k = 0; k < 3; k++) for (let i = 0; i < 2; i++) for (const side of [-1, 1]) rows.push([i * BLOCK_M + 30, k * BLOCK_M + side * (HALF_LANE_M * 2 * (k === 1 ? 2 : 1) + 1.2), 6.5, 0, 10, side > 0 ? 0 : 180, 0, 0]);
  const [cell, nx] = [4, 80];
  const bits = new Uint8Array((nx * nx) / 8);
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nx; k++) {
      const inBlock = (v: number) => {
        const m = (((v * cell - 28) % BLOCK_M) + BLOCK_M) % BLOCK_M;
        return m > 15 && m < BLOCK_M - 15 && v * cell - 28 > 0 && v * cell - 28 < 2 * BLOCK_M;
      };
      if (inBlock(i) && inBlock(k)) bits[(k * nx + i) >> 3] |= 1 << ((k * nx + i) & 7);
    }
  }
  return { version: 1, lanes, rows, hides: { x: -28, z: -28, cell, nx, nz: nx, bits: Buffer.from(bits).toString("base64") } };
}

/** Where two ways are in each other's way, and who waits (as traffic_from_xodr.py finds it) */
function meets(a: MadeWay, b: MadeWay): number[][] {
  const fine = (points: P[]): P[] => points.flatMap((p, i) => (i === 0 ? [p] : Array.from({ length: Math.ceil(Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) / 0.5) }, (_, k, n = Math.ceil(Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) / 0.5)) => [points[i - 1][0] + ((p[0] - points[i - 1][0]) * (k + 1)) / n, points[i - 1][1] + ((p[1] - points[i - 1][1]) * (k + 1)) / n] as P)));
  const [pa, pb] = [fine(a.points), fine(b.points)];
  const long = (p: P[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
  const [la, lb] = [long(pa), long(pb)];
  const out: number[][] = [];
  let run: number[] | null = null;
  const close = () => {
    if (!run) return;
    const [i0, i1, j0, j1] = run;
    const kind = a.from === b.from && i0 === 0 && j0 === 0 ? PARTS : a.to === b.to && i1 === pa.length - 1 && j1 === pb.length - 1 ? MERGES : CROSSES;
    out.push([(la * i0) / (pa.length - 1), (la * i1) / (pa.length - 1), (lb * j0) / (pb.length - 1), (lb * j1) / (pb.length - 1), kind, kind === PARTS ? 2 : yields(a, b)]);
    run = null;
  };
  pa.forEach((p, i) => {
    const near = pb.flatMap((q, k) => (Math.hypot(q[0] - p[0], q[1] - p[1]) < 2.6 ? [k] : []));
    if (!near.length) return close();
    run ??= [i, i, Infinity, -Infinity];
    run = [run[0], i, Math.min(run[2], ...near), Math.max(run[3], ...near)];
  });
  close();
  return out;
}

function yields(a: MadeWay, b: MadeWay): number {
  if (Array.isArray(a.control) && Array.isArray(b.control)) {
    if (a.control[1] !== b.control[1] || a.from === b.from) return 2;
    return a.turn < 0 === b.turn < 0 ? 2 : a.turn < 0 ? 1 : 0;
  }
  if ((a.control === 1) !== (b.control === 1)) return a.control === 1 ? 1 : 0;
  const rank = (w: MadeWay) => (w.turn === 0 ? 0 : w.turn > 0 ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) > rank(b) ? 1 : 0;
  const right = Math.sin(a.heading - b.heading);
  return Math.abs(right) < 0.5 ? 2 : right > 0 ? 1 : 0;
}

// --- A room made here ------------------------------------------------------------------------------------------------

/** A chance that is the same every run */
function dice(seed: number): () => number {
  let s = seed;
  return () => ((s = (Math.imul(s, 48271) % 2147483647 + 2147483647) % 2147483647) / 2147483647);
}

interface Line {
  delayMs: number;
  /** Of the packets on the unreliable channel */
  loss: number;
  jitterMs: number;
}

interface Channel {
  label: string;
  readyState: string;
  bufferedAmount: number;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
interface Entry {
  remoteId: string;
  pc: { close(): void; onconnectionstatechange: null };
  dc: Channel;
  ctl: Channel;
}
interface Internals {
  rtcPeers: Map<string, Entry>;
  clock: () => number;
  bindControlChannel(entry: Entry, ctl: Channel): void;
  bindDataChannel(remoteId: string, dc: Channel): void;
  becomeHost(): void;
  becomeGuest(): void;
}
const inside = (m: MultiplayerSyncManager) => m as unknown as Internals;

/** A car on the road, as a player's game has it */
interface Car {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  speed: number;
}

interface Side {
  sync: MultiplayerSyncManager;
  play: TrafficPlay;
  room: RoomTraffic;
  car: Car;
  seq: number;
  entry: Entry | null;
}

const MODELS_HERE: TrafficModel[] = [...MODELS];

class Room {
  now = 100_000;
  private readonly queue: { at: number; run: () => void }[] = [];
  private readonly random = dice(7);
  readonly host: Side;
  readonly guests: Side[] = [];
  private frame = 0;
  /** What went to the guests over the unreliable channel: how many packets, their bytes, and the largest */
  readonly traffic = { packets: 0, bytes: 0, largest: 0 };
  /** Set to drop what a guest's hello says it can do, as an older game's */
  older = new Set<number>();

  constructor(
    readonly net: TrafficNet,
    readonly line: Line,
    guests: number,
    at: Car[],
    older: number[] = [],
  ) {
    this.older = new Set(older);
    this.host = this.side(at[0]);
    inside(this.host.sync).becomeHost();
    for (let i = 0; i < guests; i++) {
      const guest = this.side(at[i + 1]);
      this.guests.push(guest);
      inside(guest.sync).becomeGuest();
      this.join(guest, i);
    }
  }

  private side(car: Car): Side {
    const sync = new MultiplayerSyncManager();
    inside(sync).clock = () => this.now;
    const play = new TrafficPlay(this.net, MODELS_HERE, 1000 + Math.floor(this.random() * 1e6));
    return { sync, play, room: new RoomTraffic(play, sync, () => this.now), car: { ...car }, seq: 0, entry: null };
  }

  private join(guest: Side, i: number): void {
    const channel = (label: string): Channel => ({ label, readyState: "open", bufferedAmount: 0, send() {}, close() {}, onopen: null, onclose: null, onmessage: null });
    const entry = (remoteId: string): Entry => ({ remoteId, pc: { close() {}, onconnectionstatechange: null }, dc: channel("f1-telemetry"), ctl: channel("f1-control") });
    const [atHost, atGuest] = [entry(`g${i}`), entry("host")];
    const older = this.older.has(i);
    let lastCtl = 0;
    for (const [from, to] of [
      [atHost, atGuest],
      [atGuest, atHost],
    ]) {
      from.dc.send = (data) => {
        const bytes = data instanceof ArrayBuffer ? data.slice(0) : (data as Uint8Array).slice().buffer;
        if (from === atHost && new Uint8Array(bytes)[0] === TRAFFIC_MAGIC) {
          this.traffic.packets++;
          this.traffic.bytes += bytes.byteLength;
          this.traffic.largest = Math.max(this.traffic.largest, bytes.byteLength);
        }
        if (this.random() < this.line.loss) return;
        this.queue.push({ at: this.now + this.line.delayMs + this.random() * this.line.jitterMs, run: () => to.dc.onmessage?.({ data: bytes }) });
      };
      from.ctl.send = (data) => {
        let text = data as string;
        if (older && from === atGuest) text = text.replace('"traffic":true,', "").replace(',"traffic":true', "");
        lastCtl = Math.max(lastCtl, this.now + this.line.delayMs);
        this.queue.push({ at: lastCtl, run: () => to.ctl.onmessage?.({ data: text }) });
      };
    }
    inside(this.host.sync).rtcPeers.set(`g${i}`, atHost);
    inside(this.host.sync).bindDataChannel(`g${i}`, atHost.dc);
    inside(this.host.sync).bindControlChannel(atHost, atHost.ctl);
    inside(guest.sync).rtcPeers.set("host", atGuest);
    inside(guest.sync).bindDataChannel("host", atGuest.dc);
    inside(guest.sync).bindControlChannel(atGuest, atGuest.ctl);
    atHost.ctl.onopen?.();
    atGuest.ctl.onopen?.();
    guest.entry = atGuest;
  }

  private pump(): void {
    this.queue.sort((a, b) => a.at - b.at);
    while (this.queue.length && this.queue[0].at <= this.now) this.queue.shift()!.run();
  }

  /** A game's frame: its own car as its player left it, then its traffic */
  private drive(side: Side, dtS: number): void {
    const { player, eye } = side.play.sim;
    const { car } = side;
    player.on = true;
    player.x = car.x;
    player.z = car.z;
    player.dirX = car.dirX;
    player.dirZ = car.dirZ;
    player.vx = car.dirX * car.speed;
    player.vz = car.dirZ * car.speed;
    player.halfLengthM = 2.3;
    player.halfWidthM = 0.95;
    eye.x = car.x;
    eye.z = car.z;
    side.room.step({ dtS, driveDtS: dtS, chosen: "heavy", level: "heavy", hour: 12, trackId: "carla_town13_slice", inMenu: false });
  }

  /** One frame of every game, `each` after it */
  run(frames: number, each?: (frame: number) => void): void {
    const dtS = 1 / 60;
    // (the lights' clock is the computer's: here it is the room's, so that every run is the same)
    const realNow = Date.now;
    Date.now = () => 1_000_000_000 + this.now;
    for (let f = 0; f < frames; f++) {
      this.now += dtS * 1000;
      this.frame++;
      this.pump();
      // (one page's lights are its own: the games here share the module)
      setLightsAhead(0);
      this.drive(this.host, dtS);
      for (const guest of this.guests) {
        if (this.frame % 2 === 0 && guest.entry) {
          const { car } = guest;
          const yaw = Math.atan2(car.dirX, car.dirZ);
          const packet = {
            peerId: guest.sync.localPeerId,
            driverCode: "GST",
            teamColorHex: "#112233",
            seq: guest.seq++,
            timestampMs: this.now,
            pos: [car.x, 0.3, car.z],
            quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
            linVel: [car.dirX * car.speed, 0, car.dirZ * car.speed],
            angVel: [0, 0, 0],
            steerAngle: 0,
            wheelRPMs: [0, 0, 0, 0],
            throttle: 0,
            brake: 0,
            trackS: 0,
            speedKmh: car.speed * 3.6,
            trackId: "carla_town13_slice",
          } as unknown as StatePacketFields;
          guest.entry.dc.send(encodeState(packet, stateInfoJson(packet)));
        }
        this.drive(guest, dtS);
      }
      setLightsAhead(0);
      each?.(f);
    }
    Date.now = realNow;
  }
}

const carsOn = (play: TrafficPlay) => play.sim.cars.filter((c) => c.on);
const byWire = (play: TrafficPlay) => new Map(carsOn(play).map((c) => [wireId(c), c]));

/** How deep two outlines are in each other (m, below 0: apart) */
function deep(a: TrafficCar, b: TrafficCar): number {
  let least = Infinity;
  for (const [ux, uz] of [
    [a.dirX, a.dirZ],
    [-a.dirZ, a.dirX],
    [b.dirX, b.dirZ],
    [-b.dirZ, b.dirX],
  ]) {
    const r = (c: TrafficCar) => (c.lengthM / 2) * Math.abs(c.dirX * ux + c.dirZ * uz) + c.halfWidthM * Math.abs(-c.dirZ * ux + c.dirX * uz);
    least = Math.min(least, r(a) + r(b) - Math.abs((b.x - a.x) * ux + (b.z - a.z) * uz));
  }
  return least;
}

/** Frame by frame: how far any car moved beyond what its speed accounts for (m) */
function jumps() {
  const was = new Map<number, { x: number; z: number; v: number }>();
  let worst = 0;
  return {
    look(play: TrafficPlay, dtS = 1 / 60): void {
      for (const c of play.sim.cars) {
        if (!c.on) {
          was.delete(c.index);
          continue;
        }
        const key = c.id * 1000 + c.index;
        const before = was.get(key);
        const v = c.mode === DRIVES ? c.v : Math.hypot(c.vx, c.vz);
        // (the player's own simulation moves in steps of 40 ms: up to one of them may fall into a frame)
        if (before) worst = Math.max(worst, Math.hypot(c.x - before.x, c.z - before.z) - Math.max(v, before.v) * Math.max(dtS, STEP_S));
        was.set(key, { x: c.x, z: c.z, v });
      }
    },
    get worst() {
      return worst;
    },
  };
}

const percentile = (values: number[], p: number) => values.length ? values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] : NaN;

// --- The streets -----------------------------------------------------------------------------------------------------

const small = parseTraffic(madeUpCity());
/** Standing at the side of the middle street */
const STANDS: Car = { x: 131, z: 137, dirX: 1, dirZ: 0, speed: 0 };
const at = (x: number, z: number): Car => ({ ...STANDS, x, z });

console.log("The packets");
{
  const room = new Room(small, { delayMs: 0, loss: 0, jitterMs: 0 }, 0, [STANDS]);
  room.run(600);
  const { sim } = room.host.play;
  const cars = carsOn(room.host.play).slice(0, 30);
  const struck = cars[1];
  sim.strike(struck, -7.3, 4.1, 1.7);
  putDent(struck, 0.6, 1.1, -0.21, 0.05);
  struck.hornUntil = sim.timeS + 1;
  cars[0].blink = BLINK_LEFT;
  cars[0].steer = -0.31;
  const content: TrafficContent = { cars, appear: [{ id: wireId(cars[0]), model: 3, paint: 0.62, bay: 17 }], gone: [3, 65535], bayGone: [5, 900], dented: [struck] };
  const bytes = encodeTraffic({ seq: 70000, timeMs: 123456, lightS: 1_800_000_000.5, seed: 0xfeedbeef, lanes: small.lanes.length, bays: small.bays.count, level: "normal", originX: 100, originZ: -50 }, content, sim.timeS);
  const back = decodeTraffic(bytes)!;
  check("there and back: what the packet says besides its cars", !!back && back.seq === 70000 % 65536 && back.timeMs === 123456 && back.lightS === 1_800_000_000.5 && back.seed === 0xfeedbeef && back.level === "normal" && back.gone.join() === "3,65535" && back.bayGone.join() === "5,900");
  let [place, heading, speed] = [0, 0, 0];
  for (const [i, c] of cars.entries()) {
    const d = back.cars[i];
    const v = c.mode === STRUCK ? Math.hypot(c.vx, c.vz) : c.v;
    place = Math.max(place, Math.abs(d.x - c.x), Math.abs(d.z - c.z), Math.abs(d.y - c.y));
    heading = Math.max(heading, Math.hypot(d.dirX - c.dirX, d.dirZ - c.dirZ));
    speed = Math.max(speed, Math.abs(d.speed - v));
  }
  check("... places to a centimetre, headings to a thirtieth of a degree, speeds to an eighth of a metre a second", place <= 0.0101 && heading < 0.0006 && speed <= 0.126, `${(place * 100).toFixed(2)} cm, ${((heading * 180) / Math.PI).toFixed(3)} degrees, ${speed.toFixed(3)} m/s`);
  const s = back.cars[1];
  check("... a car that was hit: how it slides and turns, its lamps and its horn", s.struck && s.horn && Math.hypot(s.vx + 7.3, s.vz - 4.1) < 0.25 && Math.abs(s.spin - 1.7) < 0.03);
  check("... indicators, wheels, look, parking space", back.cars[0].blink === BLINK_LEFT && Math.abs(back.cars[0].steer + 0.31) <= 0.04 && back.appear[0].model === 3 && Math.abs(back.appear[0].paint - 0.62) < 1e-4 && back.appear[0].bay === 17);
  check("... and its dents to a few centimetres", back.dents.length === 1 && back.dents[0].id === wireId(struck) && struck.dents.every((v, i) => Math.abs(back.dents[0].dents[i] - v) <= 0.026));
  check("a car takes 14 bytes", encodeTraffic(back, { ...content, cars: cars.slice(0, 2), appear: [], gone: [], bayGone: [], dented: [] }, 0).length - encodeTraffic(back, { ...content, cars: [], appear: [], gone: [], bayGone: [], dented: [] }, 0).length === 28);

  const random = dice(99);
  let [taken, threw] = [0, 0];
  for (let n = 0; n < 20_000; n++) {
    let junk: Uint8Array;
    if (n % 2) {
      junk = Uint8Array.from({ length: Math.floor(random() * 300) }, () => Math.floor(random() * 256));
      if (junk.length > 1 && n % 4 === 1) [junk[0], junk[1]] = [TRAFFIC_MAGIC, 1];
    } else {
      junk = bytes.slice(0, Math.floor(random() * bytes.length));
      for (let k = 0; k < 4 && junk.length; k++) junk[Math.floor(random() * junk.length)] = Math.floor(random() * 256);
    }
    try {
      const got = decodeTraffic(junk);
      if (got && ![got.lightS, got.originX, ...got.cars.flatMap((c) => [c.x, c.y, c.z, c.dirX, c.dirZ, c.speed, c.vx, c.vz, c.spin, c.steer])].every(Number.isFinite)) taken++;
    } catch {
      threw++;
    }
  }
  check("rubbish is refused, never thrown on, and nothing in what is read is not a number", taken === 0 && threw === 0);
  const nan = bytes.slice();
  new DataView(nan.buffer).setFloat64(17, NaN);
  const level = bytes.slice();
  level[16] = 9;
  check("... a longer or shorter packet, another version, a clock that is not a number, a level nobody knows", [bytes.slice(0, -1), Uint8Array.from([...bytes, 0]), Uint8Array.from(bytes, (b, i) => (i === 1 ? 2 : b)), nan, level].every((b) => decodeTraffic(b) === null));
  const hit = { car: 5, bay: -1, along: 1.2, side: -0.4, nx: 0, nz: 1, impact: 9, vx: 3, vz: 4, spin: -1 };
  check("a guest's hit is read as it was sent", sanitizeCityHit(hit)?.car === 5 && sanitizeControl({ type: "city_hit", ...hit })?.type === "city_hit");
  const bad = [null, 3, {}, { ...hit, car: -1 }, { ...hit, car: 1.5 }, { ...hit, impact: NaN }, { ...hit, impact: 500 }, { ...hit, vx: Infinity }, { ...hit, vz: 1e9 }, { ...hit, nx: 0, nz: 0 }, { ...hit, nx: 9 }, { ...hit, along: 100 }, { ...hit, spin: "1" }, { ...hit, bay: 1e7 }];
  check("... and refused when it makes no sense", bad.every((b) => sanitizeCityHit(b) === null) && sanitizeControl({ type: "city_hit", ...hit, impact: -1 }) === null);
  check("a room's traffic setting is a private room's, and only a level", sanitizeLobbySettings({ traffic: "heavy" }, "private").traffic === "heavy" && sanitizeLobbySettings({ traffic: "heavy" }, "public").traffic === undefined && sanitizeLobbySettings({ traffic: "lots" }, "private").traffic === undefined && sanitizeLobbySettings({}, "private").traffic === undefined);
}

// --- Guests see the host's cars --------------------------------------------------------------------------------------

console.log("Two games in a room");
for (const line of [
  { delayMs: 0, loss: 0, jitterMs: 0 },
  { delayMs: 100, loss: 0.1, jitterMs: 60 },
  { delayMs: 250, loss: 0.1, jitterMs: 120 },
]) {
  const name = `${line.delayMs} ms late, ${line.loss * 100}% lost, ±${line.jitterMs} ms`;
  const room = new Room(small, line, 1, [STANDS, at(125, 123)]);
  const [guest] = room.guests;
  const history = new Map<number, { t: number; x: number; z: number }[]>();
  const errors: number[] = [];
  const moved = jumps();
  let [missing, seen] = [0, 0];
  room.run(60 * 45, (f) => {
    // The host's cars at the time they are so
    const t = room.now - room.host.play.alpha * STEP_S * 1000;
    for (const c of carsOn(room.host.play)) {
      let h = history.get(wireId(c));
      if (!h) history.set(wireId(c), (h = []));
      if (h.at(-1)?.t !== t) h.push({ t, x: c.x, z: c.z });
      if (h.length > 90) h.shift();
    }
    if (f < 300) return;
    moved.look(guest.play);
    const shown = guest.room.guest.shownMs;
    for (const [id, c] of byWireShown(guest)) {
      const h = history.get(id);
      const k = h?.findIndex((p) => p.t >= shown) ?? -1;
      if (!h || k < 1) continue;
      const [a, b] = [h[k - 1], h[k]];
      const s = (shown - a.t) / (b.t - a.t);
      errors.push(Math.hypot(c.x - a.x - (b.x - a.x) * s, c.z - a.z - (b.z - a.z) * s));
    }
    if (f % 60 === 0) {
      seen += carsOn(room.host.play).length;
      const has = byWireShown(guest);
      missing += carsOn(room.host.play).filter((c) => !has.has(wireId(c))).length;
    }
  });
  const delay = guest.room.guest.delayMs;
  check(`${name}: the guest has the host's cars`, seen > 0 && missing / seen < 0.02 && carsOn(guest.play).length > 5, `${carsOn(guest.play).length} of ${carsOn(room.host.play).length}, ${((100 * missing) / seen).toFixed(1)}% of them missing`);
  check(`${name}: where the host had them at the time shown`, percentile(errors, 0.5) < 0.08 && percentile(errors, 0.95) < 0.6, `median ${percentile(errors, 0.5).toFixed(3)} m, 95% ${percentile(errors, 0.95).toFixed(2)} m, shown ${delay.toFixed(0)} ms behind`);
  check(`${name}: and they never jump`, moved.worst < 0.5, `furthest beyond its speed ${moved.worst.toFixed(2)} m`);
  if (line.delayMs === 0) {
    const perS = room.traffic.packets / 45;
    check("a guest is sent about ten packets a second, none over the size", perS > 9 && perS < 10.5 && room.traffic.largest <= MAX_TRAFFIC_BYTES, `${perS.toFixed(1)} a second, ${(room.traffic.bytes / room.traffic.packets).toFixed(0)} bytes on average, ${room.traffic.largest} at most`);
    check("the host shows the room its traffic setting", room.host.sync.lobby?.settings.traffic === "heavy" && guest.sync.lobby?.settings.traffic === "heavy");
    check("the guest's parked cars are the host's", carsOn(guest.play).length > 0 && guest.play.sim.parked.seededBy === room.host.play.sim.parked.seededBy && guest.play.sim.parked.taken.every((v, i) => v === room.host.play.sim.parked.taken[i]));
  }
}

/** A guest's cars by the host's numbers */
function byWireShown(guest: Side): Map<number, TrafficCar> {
  const puppets = (guest.room.guest as unknown as { puppets: Map<number, { id: number; car: TrafficCar | null }> }).puppets;
  return new Map([...puppets.values()].filter((p) => p.car?.on && p.id >= 0).map((p) => [p.id, p.car!]));
}

// --- A guest's hit ---------------------------------------------------------------------------------------------------

/** Puts the guest's car against the back of one of the cars it sees, going faster than it */
function meet(room: Room, guest: Side): { id: number; car: TrafficCar } {
  const { sim } = guest.play;
  const [id, car] = [...byWireShown(guest)].filter(([, c]) => c.mode === DRIVES).sort(([, a], [, b]) => Math.hypot(a.x - guest.car.x, a.z - guest.car.z) - Math.hypot(b.x - guest.car.x, b.z - guest.car.z))[0];
  const back = car.lengthM / 2 + 2.2;
  Object.assign(guest.car, { x: car.x - car.dirX * back, z: car.z - car.dirZ * back, dirX: car.dirX, dirZ: car.dirZ, speed: car.v + 9 });
  void sim;
  return { id, car };
}

for (const line of [
  { delayMs: 0, loss: 0, jitterMs: 0 },
  { delayMs: 120, loss: 0.05, jitterMs: 40 },
]) {
  console.log(`A guest's hit (${line.delayMs} ms)`);
  const room = new Room(small, line, 1, [STANDS, at(125, 123)]);
  const [guest] = room.guests;
  room.run(60 * 8);
  const { id, car } = meet(room, guest);
  room.run(12);
  const target = byWireShown(guest).get(id)!;
  const before = { x: target.x, z: target.z, v: target.v };
  const { player } = guest.play.sim;
  const back = target.lengthM / 2 + 2.2;
  Object.assign(player, { x: target.x - target.dirX * back, z: target.z - target.dirZ * back });
  guest.car.speed = target.v + 9;
  player.vx = target.dirX * guest.car.speed;
  player.vz = target.dirZ * guest.car.speed;
  guest.room.hit(`t${target.id}`, 9);
  check("the car it hit moves at once on its own screen", target.mode === STRUCK && Math.hypot(target.vx, target.vz) > before.v + 3 && target.knocks > 0, `from ${before.v.toFixed(1)} to ${Math.hypot(target.vx, target.vz).toFixed(1)} m/s`);
  // (the guest's own car stops behind what it hit)
  guest.car.speed = 0;
  const moved = jumps();
  let atHost: TrafficCar | undefined;
  let after = 0;
  room.run(60 * 4, (f) => {
    moved.look(guest.play);
    const h = byWire(room.host.play).get(id);
    if (!atHost && h?.mode === STRUCK) [atHost, after] = [h, f];
  });
  const mine = byWireShown(guest).get(id)!;
  check("the host strikes it", !!atHost && after / 60 < line.delayMs / 1000 + 0.2, `after ${((after / 60) * 1000).toFixed(0)} ms`);
  check("both games end with it in the same place", !!atHost && !!mine && Math.hypot(mine.x - atHost.x, mine.z - atHost.z) < 0.15 && Math.hypot(mine.dirX - atHost.dirX, mine.dirZ - atHost.dirZ) < 0.03, atHost && mine ? `${Math.hypot(mine.x - atHost.x, mine.z - atHost.z).toFixed(3)} m apart, ${Math.hypot(atHost.x - before.x, atHost.z - before.z).toFixed(1)} m from where it was hit` : "");
  check("the host's word takes over without a jump", moved.worst < 0.6, `furthest beyond its speed ${moved.worst.toFixed(2)} m`);
  check("and with the same dent", !!atHost && !!mine && atHost.knocks > 0 && atHost.dents.every((v, i) => Math.abs(v - mine.dents[i]) < 0.03));
  void car;
}

console.log("Who hears of a guest's hit");
{
  const room = new Room(small, { delayMs: 60, loss: 0.02, jitterMs: 20 }, 2, [STANDS, at(125, 123), at(125, 127)]);
  const [guest, other] = room.guests;
  room.run(60 * 8);
  const { id } = meet(room, guest);
  room.run(12);
  const told = [room.host.play, guest.play, other.play].map((play) => {
    const list: { id: number; own: boolean; ms: number; far: number }[] = [];
    play.sim.state.onCrash = (c) => void (wireId(c.car) === id || c.own || c.car.dents.some((v) => v !== 0) ? list.push({ id: c.car.id, own: c.own, ms: c.ms, far: Math.hypot(c.x - c.car.x, c.z - c.car.z) - c.car.lengthM / 2 }) : 0);
    return list;
  });
  const target = byWireShown(guest).get(id)!;
  const { player } = guest.play.sim;
  const back = target.lengthM / 2 + 2.2;
  Object.assign(player, { x: target.x - target.dirX * back, z: target.z - target.dirZ * back });
  guest.car.speed = target.v + 9;
  player.vx = target.dirX * guest.car.speed;
  player.vz = target.dirZ * guest.car.speed;
  guest.room.hit(`t${target.id}`, 9);
  guest.car.speed = 0;
  room.run(60 * 4);
  const [atHost, atGuest, atOther] = told;
  const say = (list: { own: boolean; ms: number }[]) => list.map((c) => `${c.own ? "own " : ""}${c.ms.toFixed(1)}`).join(", ") || "nothing";
  check("the one who did it is told once, as their own", atGuest.filter((c) => c.own).length === 1 && atGuest[0].own, say(atGuest));
  check("... the host as somebody else's", atHost.length >= 1 && !atHost[0].own && Math.abs(atHost[0].ms - 9) < 0.5, say(atHost));
  check("... and so is another guest, about as hard, at the car", atOther.length >= 1 && atOther.every((c) => !c.own && c.far < 0.5) && Math.abs(atOther[0].ms - 9) < 5, say(atOther));
  const heard = atOther.length;
  room.run(60 * 8);
  check("a car that stays bent is told of no more", told.every((list, i) => i < 2 || list.length === heard), say(atOther));
}

console.log("A parked car, and hits that are not taken");
{
  const room = new Room(small, { delayMs: 80, loss: 0, jitterMs: 20 }, 1, [STANDS, at(125, 123)]);
  const [guest] = room.guests;
  room.run(60 * 8);
  const { parked } = guest.play.sim;
  const bay = parked.taken.findIndex((t, i) => t === 1 && Math.hypot(parked.x[i] - 131, parked.z[i] - 137) < 60);
  Object.assign(guest.car, { x: parked.x[bay] - parked.dirX[bay] * 4.5, z: parked.z[bay] - parked.dirZ[bay] * 4.5, dirX: parked.dirX[bay], dirZ: parked.dirZ[bay], speed: 6 });
  room.run(20);
  Object.assign(guest.play.sim.player, { x: parked.x[bay] - parked.dirX[bay] * 4.4, z: parked.z[bay] - parked.dirZ[bay] * 4.4, vx: parked.dirX[bay] * 6, vz: parked.dirZ[bay] * 6 });
  guest.room.hit(`p${bay}`, 6);
  const own = carsOn(guest.play).filter((c) => c.bay === bay);
  check("a parked car a guest hits leaves its space at once", !parked.taken[bay] && own.length === 1 && own[0].mode === STRUCK);
  guest.car.speed = 0;
  room.run(60 * 3);
  const theirs = carsOn(room.host.play).filter((c) => c.bay === bay);
  const mine = carsOn(guest.play).filter((c) => c.bay === bay);
  check("... and the host has the same one car of it, in the same place", !room.host.play.sim.parked.taken[bay] && theirs.length === 1 && mine.length === 1 && Math.hypot(theirs[0].x - mine[0].x, theirs[0].z - mine[0].z) < 0.2, theirs[0] && mine[0] ? `${Math.hypot(theirs[0].x - mine[0].x, theirs[0].z - mine[0].z).toFixed(3)} m apart` : `${theirs.length} and ${mine.length}`);

  const hostSide = room.host.room;
  const far = carsOn(room.host.play).filter((c) => c.mode === DRIVES).sort((a, b) => Math.hypot(b.x - guest.car.x, b.z - guest.car.z) - Math.hypot(a.x - guest.car.x, a.z - guest.car.z))[0];
  const forged = { car: wireId(far), bay: -1, along: 0, side: 0, nx: 1, nz: 0, impact: 40, vx: 40, vz: 0, spin: 3 };
  const tell = (hit: object) => (guest.sync as unknown as { sendCityHit(h: object): void }).sendCityHit(hit);
  tell(forged);
  room.run(30);
  check("a hit on a car nowhere near the guest is not taken", far.mode === DRIVES, `${Math.hypot(far.x - guest.car.x, far.z - guest.car.z).toFixed(0)} m away`);
  const near = carsOn(room.host.play).filter((c) => c.mode === DRIVES && Math.hypot(c.x - guest.car.x, c.z - guest.car.z) < 14);
  Object.assign(guest.car, { speed: 0 });
  const one = near[0] ?? far;
  Object.assign(guest.car, { x: one.x - one.dirX * 5, z: one.z - one.dirZ * 5 });
  room.run(30);
  const v = one.v;
  tell({ ...forged, car: wireId(one), impact: 80, vx: 90, vz: 90 });
  room.run(20);
  check("... and one that is said to be faster than the two could be is cut down to size", one.mode === STRUCK && Math.hypot(one.vx, one.vz) < v + (v + 10) * 2 + 2, `${Math.hypot(one.vx, one.vz).toFixed(1)} m/s for ${v.toFixed(1)} m/s`);
  let struck = 0;
  const some = carsOn(room.host.play).filter((c) => c.mode === DRIVES && Math.hypot(c.x - guest.car.x, c.z - guest.car.z) < 14 + 0.1);
  const spy = hostSide as unknown as { host: { hit(peer: string, hit: object, now: number): TrafficCar | null } };
  for (let n = 0; n < 40; n++) if (spy.host.hit(guest.sync.localPeerId, { ...forged, car: wireId(some[0] ?? one), impact: 2, vx: 1, vz: 0 }, room.now + 5000)) struck++;
  check("... and no more than a few a second are heard", struck <= 6, `${struck} of 40`);
  check("a hit from someone who is not in the room is not heard", spy.host.hit("nobody", forged, room.now + 9000) === null);
}

// --- The host is lost ------------------------------------------------------------------------------------------------

console.log("The host is lost");
{
  const room = new Room(small, { delayMs: 90, loss: 0.05, jitterMs: 40 }, 1, [STANDS, at(125, 123)]);
  const [guest] = room.guests;
  room.run(60 * 10);
  const had = carsOn(guest.play).length;
  const moved = jumps();
  moved.look(guest.play);
  const start = new Map(carsOn(guest.play).map((c) => [c.id, { x: c.x, z: c.z }]));
  // The link to the host closes
  guest.entry!.dc.onclose?.();
  guest.entry = null;
  let overlap = -Infinity;
  room.run(60 * 15, (f) => {
    moved.look(guest.play);
    if (f < 120 || f % 6) return;
    const cars = carsOn(guest.play).filter((c) => c.mode === DRIVES);
    for (const [i, a] of cars.entries()) for (const b of cars.slice(i + 1)) if (Math.abs(a.x - b.x) + Math.abs(a.z - b.z) < 14) overlap = Math.max(overlap, deep(a, b));
  });
  const still = carsOn(guest.play).filter((c) => start.has(c.id));
  const gone = still.filter((c) => Math.hypot(c.x - start.get(c.id)!.x, c.z - start.get(c.id)!.z) > 10);
  check("the guest carries on with the cars as it last saw them", guest.room.role === "orphan" && still.length > had * 0.8 && gone.length > still.length * 0.4, `${still.length} of ${had} still there, ${gone.length} of them driven on`);
  check("... without a jump", moved.worst < 0.8, `furthest beyond its speed ${moved.worst.toFixed(2)} m`);
  check("... each in its lane again, none through another", carsOn(guest.play).every((c) => c.mode !== DRIVES || c.lane >= 0) && overlap < 0.4, `deepest ${overlap.toFixed(2)} m`);
}

// --- The host's page out of sight ------------------------------------------------------------------------------------

/** No frames on the host, only its worker's ticks, this far apart (ms): how the guest's cars then move */
function outOfSight(room: Room, leastMs: number, mostMs: number): { worst: number; drove: number; cars: number; again: number } {
  const [guest] = room.guests;
  const moved = Object.assign(jumps(), { again: 0 });
  moved.look(guest.play);
  const start = new Map(carsOn(guest.play).map((c) => [c.id, { x: c.x, z: c.z }]));
  const chance = dice(5);
  let next = 0;
  const step = room.host.room.step;
  room.host.room.step = () => {};
  room.run(60 * 12, () => {
    if (room.now >= next) {
      room.host.room.background();
      next = room.now + leastMs + chance() * (mostMs - leastMs);
    }
    moved.look(guest.play);
  });
  room.host.room.step = step;
  // Back in sight: the first frame's time is the longest a frame may have, and the ticks have had it already
  const before = room.host.play.sim.timeS;
  const sinceS = (room.now - (room.host.room as unknown as { tickedMs: number }).tickedMs) / 1000;
  step.call(room.host.room, { dtS: 0.24, driveDtS: 0.24, chosen: "heavy", level: "heavy", hour: 12, trackId: "carla_town13_slice", inMenu: false });
  if (room.host.play.sim.timeS - before > Math.min(sinceS, 0.24) + STEP_S + 1e-9) moved.again++;
  const still = carsOn(guest.play).filter((c) => start.has(c.id));
  return { worst: moved.worst, drove: still.filter((c) => Math.hypot(c.x - start.get(c.id)!.x, c.z - start.get(c.id)!.z) > 10).length, cars: still.length, again: moved.again };
}

console.log("The host's page is out of sight");
for (const [least, most] of [
  [100, 130],
  [600, 1100],
]) {
  const room = new Room(small, { delayMs: 40, loss: 0, jitterMs: 10 }, 1, [STANDS, at(125, 123)]);
  room.run(60 * 8);
  const seen = outOfSight(room, least, most);
  check(`ticks ${least} to ${most} ms apart: the guest's cars drive on, without a jump`, seen.drove > seen.cars * 0.3 && seen.worst < 0.8, `${seen.drove} of ${seen.cars} drove on, furthest beyond its speed ${seen.worst.toFixed(2)} m`);
  check("... and back in sight, the streets are not moved by the same time twice", seen.again === 0);
}

// --- An older game in the room ---------------------------------------------------------------------------------------

console.log("An older game in the room");
{
  const room = new Room(small, { delayMs: 30, loss: 0, jitterMs: 0 }, 2, [STANDS, at(125, 123), at(137, 137)], [1]);
  const [guest, older] = room.guests;
  let toOlder = 0;
  const receive = older.entry!.dc.onmessage!;
  older.entry!.dc.onmessage = (ev) => {
    if (new Uint8Array(ev.data as ArrayBuffer)[0] === TRAFFIC_MAGIC) toOlder++;
    receive(ev);
  };
  room.run(60 * 6);
  check("the host sends traffic only to games that can show it", room.host.sync.trafficGuests().length === 1 && toOlder === 0 && carsOn(guest.play).length > 0 && carsOn(older.play).length === 0);
  check("... and drives round the older one's car all the same", room.host.play.sim.others.length === 2);
  const sample = encodeTraffic({ seq: 1, timeMs: 1, lightS: 1, seed: 1, lanes: 1, bays: 1, level: "light", originX: 0, originZ: 0 }, { cars: [], appear: [], gone: [], bayGone: [], dented: [] }, 0);
  const state = decodeState(sample, new StateInfoMemory());
  check("an older game would drop a packet of traffic: no bundle and no car state", !isBundle(sample) && !state.ok && state.reason === "version" && statePacketsOf(sample.buffer).length === 1);
  check("... and a message it does not know says nothing", sanitizeControl({ type: "city_something_new" }) === null);
}

// --- The player alone ------------------------------------------------------------------------------------------------

console.log("Alone");
{
  const run = (wrap: "none" | "alone" | "host") => {
    let now = 0;
    const play = new TrafficPlay(small, MODELS_HERE, 77);
    const link = { lobby: wrap === "host" ? { settings: { traffic: "heavy" as const } } : null, isHost: true, inScheduledRace: false, hostGone: false, viewDelayMs: 0, hostNowMs: () => now, setLobbySettings() {}, trafficGuests: () => [], trafficPeers: () => [], sendTraffic() {}, sendCityHit() {}, onTraffic: null, onCityHit: null };
    const room = new RoomTraffic(play, link, () => now);
    const realNow = Date.now;
    Date.now = () => 1_000_000 + now;
    let hash = 0;
    for (let f = 0; f < 60 * 90; f++) {
      now += 1000 / 60;
      const { player, eye } = play.sim;
      const x = 131 + 60 * Math.sin(f / 500);
      Object.assign(player, { on: true, x, z: 132, dirX: 1, dirZ: 0, vx: Math.cos(f / 500) * 7, vz: 0, flashes: f % 700 < 20 });
      Object.assign(eye, { x, z: 132 });
      if (wrap === "none") {
        play.setLevel("heavy", 12);
        play.advance(1 / 60, Date.now() / 1000);
      } else room.step({ dtS: 1 / 60, driveDtS: 1 / 60, chosen: "heavy", level: "heavy", hour: 12, trackId: "carla_town13_slice", inMenu: false });
      if (f % 40 === 0) for (const c of carsOn(play)) hash = (Math.imul(hash, 31) + Math.round(c.x * 1e4) + Math.round(c.z * 1e4) * 7 + c.id) | 0;
    }
    Date.now = realNow;
    return `${hash}:${carsOn(play).length}`;
  };
  const [plain, alone, host] = [run("none"), run("alone"), run("host")];
  check("alone, and hosting an empty room, the traffic runs as it did before", plain === alone && plain === host, plain);
}

// --- Far apart (Town13) ----------------------------------------------------------------------------------------------

const FILE = "public/tracks/carla_town13_slice/traffic.json";
if (existsSync(FILE)) {
  console.log("Players far apart (Town13)");
  const city = parseTraffic(JSON.parse(readFileSync(FILE, "utf8")) as TrafficJson);
  // Places at the kerb far apart from each other
  const spot = (x: number, z: number): Car => {
    let best = 0;
    for (let i = 0; i < city.bays.count; i++) if (Math.hypot(city.bays.x[i] - x, city.bays.z[i] - z) < Math.hypot(city.bays.x[best] - x, city.bays.z[best] - z)) best = i;
    return { x: city.bays.x[best], z: city.bays.z[best], dirX: Math.cos(city.bays.look[best]), dirZ: Math.sin(city.bays.look[best]), speed: 0 };
  };
  const spots = [spot(0, 0), spot(700, 600), spot(-700, -600)];
  const room = new Room(city, { delayMs: 60, loss: 0.02, jitterMs: 30 }, 2, spots);
  const sim = room.host.play.sim;
  const known = new Map<number, { x: number; z: number; dirX: number; dirZ: number; half: number; mode: number }>();
  let [appeared, vanished, seenNew, seenGone] = [0, 0, 0, 0];
  const eyes = () => [sim.player, ...room.host.play.sim.others].map((p) => ({ x: p.x, z: p.z }));
  room.run(60 * 90, (f) => {
    if (f % 6) return;
    const now = new Set<number>();
    for (const c of carsOn(room.host.play)) {
      now.add(c.id);
      // (one that left a parking space was there before)
      if (!known.has(c.id) && f > 600 && c.bay < 0) {
        appeared++;
        if (eyes().some((e) => Math.hypot(c.x - e.x, c.z - e.z) < 650 && !city.hides.hidden(e.x, e.z, c.x, c.z))) seenNew++;
      }
      known.set(c.id, { x: c.x, z: c.z, dirX: c.dirX, dirZ: c.dirZ, half: c.lengthM / 2, mode: c.mode });
    }
    for (const [id, c] of known) {
      if (now.has(id)) continue;
      known.delete(id);
      if (f <= 600) continue;
      vanished++;
      if (c.mode === DRIVES && eyes().some((e) => Math.hypot(c.x - e.x, c.z - e.z) < 640 && !city.hides.hidden(e.x, e.z, c.x, c.z))) seenGone++;
    }
  });
  check("cars come and go out of everybody's sight", appeared > 30 && vanished > 30 && seenNew === 0 && seenGone === 0, `${appeared} came, ${vanished} went, ${seenNew} and ${seenGone} in somebody's view`);
  const within = (play: TrafficPlay, s: Car) => carsOn(play).filter((c) => Math.hypot(c.x - s.x, c.z - s.z) < 250).length;
  const round = spots.map((s) => within(room.host.play, s));
  // What each would have round them alone, at the same place
  const alone = spots.map((s) => {
    const solo = new Room(city, { delayMs: 0, loss: 0, jitterMs: 0 }, 0, [s]);
    solo.run(60 * 90);
    return within(solo.host.play, s);
  });
  check("every player has traffic round them, most of what they would have alone", round.every((n, i) => n >= alone[i] * 0.6), `${round.join(", ")} cars within 250 m, alone ${alone.join(", ")}; ${carsOn(room.host.play).length} in all`);
  const guests = room.guests.map((g, i) => ({ all: carsOn(g.play).length, near: carsOn(g.play).filter((c) => Math.hypot(c.x - spots[i + 1].x, c.z - spots[i + 1].z) < 250).length, host: round[i + 1] }));
  check("... and a guest is shown the ones near it", guests.every((g) => g.near >= g.host * 0.9 && g.all < 250), guests.map((g) => `${g.near} of ${g.host} near, ${g.all} in all`).join("; "));
  const perGuest = room.traffic.bytes / room.traffic.packets;
  const busy = new Room(city, { delayMs: 40, loss: 0, jitterMs: 10 }, 1, [spots[0], { ...spots[0], x: spots[0].x + 3, z: spots[0].z + 3 }]);
  busy.run(60 * 10);
  const late = outOfSight(busy, 600, 1100);
  check("with more cars than a packet holds, a host ticking seldom still leaves none behind to jump", late.worst < 0.8, `${late.cars} cars, furthest beyond its speed ${late.worst.toFixed(2)} m`);
  console.log(`      a guest, on the heavy setting: ${(room.traffic.packets / 2 / 90).toFixed(1)} packets a second of ${perGuest.toFixed(0)} bytes (${room.traffic.largest} at most), ${((perGuest * 10 * 3600) / 1e6).toFixed(0)} MB an hour from the host; the room server carries none of it`);
}

console.log(failed === 0 ? "\nall free roam room traffic checks passed" : `\n${failed} checks failed`);
process.exit(failed === 0 ? 0 : 1);
