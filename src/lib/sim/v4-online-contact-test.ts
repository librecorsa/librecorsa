/**
 * Contact between two players' cars on V4, over a slow link (npx tsx src/lib/sim/v4-online-contact-test.ts, on the
 * built st WASM).
 *
 * Two pages, each with its own V4 world (one AMG GT3) and its own `MultiplayerSyncManager`; their state packets cross
 * a link with 40, 100 and 200 ms of delay (±10 ms) at the direct rate (60 Hz), and at the race server's 20 Hz. Each
 * frame goes as the session's does: the car steps, the others are drawn for now, `touchOtherPlayers` puts the solid
 * ones into V4's feed (`set_remote_cars`), V4's incidents are read back. Three touches on a straight: side by side,
 * a tap from behind, a hard hit (25 m/s closing).
 *
 * Held: no car is thrown (speed, yaw, height stay sane), the cars don't stick, neither passes through the other, and
 * a car is only hit while the other one is at it on its own screen.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as THREE from "three";
import { STATE_SEND_HZ, RACE_SERVER_STATE_SEND_HZ, type NetworkVehiclePacket } from "../net/wire";
import { DEFAULT_PLAYER_SETTINGS } from "../settings/player-settings";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { serializeDriverAidsJson } from "../v4-aids-serializer";
import { inputFlagsOf, steerOf } from "../v4-session-adapter";
import { TrackColliderQuery, TrackWallQuery } from "./f12026-car/TrackColliderQuery";
import { MultiplayerSyncManager, type InterpolatedPeerState } from "./multiplayer-sync";
import { touchOtherPlayers } from "./online-contacts";
import type { SimulatorCar } from "./simulator-car";
import { CarPoseFrame, InputCommand, SAB_CMD_OFFSET, SimSharedBufferView } from "./transport/abi";
import { encodeTrackCollider, encodeTrackWalls } from "./transport/track-codec";
import { VEHICLE_CODE_AMG_GT3 } from "./transport/vehicle-codes";
import type { WasmSimWorldLike } from "./transport/wasm-loader";
import { remoteContactBox } from "./ai-opponents";
import { V4RemoteFeed, V4RemoteIncidentReader } from "./v4-remote-cars";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DT = 0.002;
const FRAME_S = 1 / 60;

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => WasmSimWorldLike & { set_remote_cars(feed: Float32Array): void };
}
let glue: Glue;

const AIDS = (() => {
  const dials = VEHICLE_MODELS["amg-gt3"].simProfile!.assistDials.semi_pro;
  return serializeDriverAidsJson(
    "amg-gt3",
    { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" },
    { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel },
    true,
    true
  );
})();

/** A flat straight along +Z, 80 m wide, its wall far off */
const straight = (() => {
  const root = new THREE.Group();
  const g = new THREE.PlaneGeometry(80, 3000, 4, 60);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, 1200);
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  const wg = new THREE.BoxGeometry(1, 2, 3000);
  wg.translate(45, 1, 1200);
  const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial());
  wall.name = "Track_Collider_Wall_1";
  root.add(wall);
  root.updateMatrixWorld(true);
  return {
    ground: encodeTrackCollider(TrackColliderQuery.fromTrackRoot(root).toBuffers()),
    walls: encodeTrackWalls(TrackWallQuery.fromTrackRoot(root).toBuffers()),
  };
})();

/** Where a car is and how it moves, as its own page has it */
interface Own {
  x: number;
  y: number;
  z: number;
  q: [number, number, number, number];
  vx: number;
  vy: number;
  vz: number;
  /** rad/s, + turning right, as the packet says it */
  yaw: number;
}

/** What the driver is after: a speed and a line */
interface Aim {
  speedMs: number;
  x: number;
}

class Page {
  readonly world: InstanceType<Glue["WasmSimWorld"]>;
  readonly mp: MultiplayerSyncManager;
  private readonly image = new Uint8Array(new ArrayBuffer(SimSharedBufferView.create(false).buffer.byteLength));
  private readonly sab: SimSharedBufferView;
  private readonly feed = new V4RemoteFeed();
  private readonly incidents = new V4RemoteIncidentReader();
  private seq = 0;
  private stepDebt = 0;
  own: Own = { x: 0, y: 0, z: 0, q: [0, 0, 0, 1], vx: 0, vy: 0, vz: 0, yaw: 0 };
  /** The other car as drawn for the last frame (what the step that follows runs into) */
  drawn: { x: number; z: number; fx: number; fz: number } | null = null;
  /** Incidents with the other car: when (s), closing speed, and whether the drawn car was at this one then */
  readonly hits: { t: number; impactMs: number; atIt: boolean }[] = [];

  constructor(
    readonly id: string,
    x: number,
    z: number,
    speedMs: number
  ) {
    this.world = new glue.WasmSimWorld();
    this.world.load_track_lctg(straight.ground);
    this.world.load_walls_lctw(straight.walls);
    this.world.set_driver_aids!(0, AIDS);
    this.world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0, z, 0, speedMs);
    this.sab = new SimSharedBufferView(this.image.buffer);
    this.mp = new MultiplayerSyncManager();
    this.mp.predictRemotePlayers = true;
    this.own = { x, y: 0, z, q: [0, 0, 0, 1], vx: 0, vy: 0, vz: speedMs, yaw: 0 };
  }

  /** The heading off the straight (rad, + towards +x) */
  private heading(): number {
    const [x, y, z, w] = this.own.q;
    return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
  }

  /** One frame of the car: a plain cruise-and-lane driver's inputs into V4 */
  step(aim: Aim, steerSign: number, now: number): void {
    const v = Math.hypot(this.own.vx, this.own.vz);
    const err = aim.speedMs - v;
    const throttle = Math.max(0, Math.min(1, 0.25 + 0.35 * err));
    const brake = err < -1.5 ? Math.min(0.6, -0.08 * (err + 1.5)) : 0;
    const want = Math.max(-0.04, Math.min(0.04, (aim.x - this.own.x) * 0.02));
    const steer = Math.max(-0.2, Math.min(0.2, steerSign * (1.6 * (want - this.heading()))));
    this.stepDebt += FRAME_S / DT;
    const steps = Math.floor(this.stepDebt);
    this.stepDebt -= steps;
    const inputs = { throttle: brake > 0 ? 0 : throttle, brake, clutch: 0, analogSteer: steer };
    const dv = this.sab.view;
    const C = InputCommand.f;
    this.image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
    dv.setUint32(SAB_CMD_OFFSET + C.seq.offset, ++this.seq, true);
    dv.setUint32(SAB_CMD_OFFSET + C.flags.offset, inputFlagsOf(inputs), true);
    dv.setFloat64(SAB_CMD_OFFSET + C.frame_dt_s.offset, FRAME_S, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.throttle.offset, inputs.throttle, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.brake.offset, inputs.brake, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.steer.offset, steerOf(inputs), true);
    dv.setFloat32(SAB_CMD_OFFSET + C.clutch.offset, 0, true);
    dv.setUint32(SAB_CMD_OFFSET + C.folded_frames.offset, 1, true);
    this.world.step_500hz(this.image, steps);
    // (the image's frames are its first slots; the worker's publish of them is what the field's reader waits for)
    this.sab.publish("field", 0);
    const o = this.sab.poseOffset(0, 0);
    const f = CarPoseFrame.f;
    const d = (at: number) => dv.getFloat64(o + at, true);
    const s = (at: number) => dv.getFloat32(o + at, true);
    this.own = {
      x: d(f.pos.offset),
      y: d(f.pos.offset + 8),
      z: d(f.pos.offset + 16),
      q: [d(f.quat.offset), d(f.quat.offset + 8), d(f.quat.offset + 16), d(f.quat.offset + 24)],
      vx: s(f.vel.offset),
      vy: s(f.vel.offset + 4),
      vz: s(f.vel.offset + 8),
      yaw: -s(f.yaw_rate.offset),
    };
    // V4's contacts of the steps just run, against the car as fed before them
    this.incidents.drain(this.sab, this.feed, (_peer, impactMs) => {
      this.hits.push({ t: now, impactMs, atIt: this.atIt() });
    });
  }

  /** Is the drawn car at this one (both boxes grown 1 m along, 0.6 m across: a frame's travel and the box's corners) */
  private atIt(): boolean {
    const other = this.drawn;
    if (!other) return false;
    const box = remoteContactBox("amg-gt3");
    const dx = other.x - this.own.x;
    const dz = other.z - this.own.z;
    const along = dx * other.fx + dz * other.fz;
    const across = dx * other.fz - dz * other.fx;
    return Math.abs(along) <= 2 * box.halfLengthM + 1 && Math.abs(across) <= 2 * box.halfWidthM + 0.6;
  }

  packet(): Omit<NetworkVehiclePacket, "peerId" | "timestampMs"> {
    const o = this.own;
    return {
      driverCode: this.id,
      teamColorHex: "#ffffff",
      vehicle: "amg-gt3",
      pos: [o.x, o.y, o.z],
      quat: o.q,
      linVel: [o.vx, o.vy, o.vz],
      angVel: [0, o.yaw, 0],
      steerAngle: 0,
      wheelRPMs: [0, 0, 0, 0],
      throttle: 0,
      brake: 0,
      trackS: o.z,
      speedKmh: Math.hypot(o.vx, o.vz) * 3.6,
    };
  }

  /** The rest of the session's frame: the others drawn for now, the solid ones into V4's feed */
  meet(nowMs: number, peers: readonly InterpolatedPeerState[]): void {
    this.feed.begin();
    const o = this.own;
    touchOtherPlayers(
      {} as SimulatorCar,
      peers,
      {
        dtS: FRAME_S,
        driving: true,
        collisionMode: "on",
        localSafetyGhost: false,
        race: null,
        frame: null,
        guard: null,
        guardSelf: { x: o.x, z: o.z, vx: o.vx, vz: o.vz, brake: 0 },
        inPitlane: () => false,
        v4Feed: { feed: this.feed, ageS: 0 },
      },
      { x: o.vx, z: o.vz }
    );
    this.world.set_remote_cars(this.feed.end());
    const p = peers[0];
    if (p) {
      const q = p.quaternion;
      this.drawn = { x: p.position.x, z: p.position.z, fx: 2 * (q.x * q.z + q.w * q.y), fz: 1 - 2 * (q.x * q.x + q.y * q.y) };
    } else this.drawn = null;
  }

  dispose(): void {
    this.mp.dispose();
    this.world.free();
  }
}

/** Which way the steering input turns this build's car: +1 when a positive one takes it towards +x */
function steerSignOf(): number {
  const p = new Page("P", 0, 0, 40);
  for (let i = 0; i < 90; i++) p.step({ speedMs: 40, x: 8 }, 1, 0);
  const sign = p.own.x > 0 ? 1 : -1;
  p.dispose();
  return sign;
}

interface Scenario {
  name: string;
  a: { x: number; z: number; speedMs: number };
  b: { x: number; z: number; speedMs: number };
  /** Each car's aim `t` s after the two see each other */
  aims(t: number, a: Page, b: Page): [Aim, Aim];
  seconds: number;
  /** A speed neither car may pass, and one neither may fall under (m/s) */
  speed: [number, number];
  /** Yaw rate neither may pass (rad/s) */
  yaw: number;
}

/** Both cars hold one speed this long first: the gearbox finds its gear and the two pages see each other */
const SETTLE_S = 6;

const SCENARIOS: Scenario[] = [
  {
    // B leans in until the two are 1.8 m apart centre to centre, stays 2 s, goes back out
    name: "side by side, a light touch",
    a: { x: -1.6, z: 0, speedMs: 45 },
    b: { x: 1.6, z: 0, speedMs: 45 },
    aims: (t) => [
      { speedMs: 45, x: -1.6 },
      { speedMs: 45, x: t > 1 && t < 5 ? 0.0 : 2.4 },
    ],
    seconds: 9,
    speed: [39, 50],
    yaw: 0.6,
  },
  {
    // B closes at 2 m/s, then falls back
    name: "a tap from behind",
    a: { x: 0, z: 9, speedMs: 42 },
    b: { x: 0, z: 0, speedMs: 42 },
    aims: (t) => [
      { speedMs: 42, x: 0 },
      { speedMs: t < 6 ? 44 : 39, x: 0 },
    ],
    seconds: 10,
    speed: [34, 50],
    yaw: 0.8,
  },
  {
    // B opens the throttle from 90 m back and runs into A at some 25 m/s closing, then brakes
    name: "a hard hit from behind",
    a: { x: 0, z: 90, speedMs: 25 },
    b: { x: 0, z: 0, speedMs: 25 },
    aims: (_t, _a, b) => [
      { speedMs: 25, x: 0 },
      { speedMs: b.hits.length > 0 ? 20 : 55, x: 0 },
    ],
    seconds: 11,
    speed: [8, 55],
    yaw: 3,
  },
];

function run(sc: Scenario, delayMs: number, hz: number, steerSign: number): void {
  let seed = 11;
  const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const A = new Page("A", sc.a.x, sc.a.z, sc.a.speedMs);
  const B = new Page("B", sc.b.x, sc.b.z, sc.b.speedMs);
  A.mp.setPeerRttMs("B", 2 * delayMs);
  B.mp.setPeerRttMs("A", 2 * delayMs);
  const queue: { at: number; to: Page; pkt: NetworkVehiclePacket }[] = [];
  let nowMs = 1000;
  let lastSend = -Infinity;
  let seq = 0;
  let minSpeed = Infinity;
  let maxSpeed = 0;
  let maxYaw = 0;
  let maxHeight = 0;
  let restY = NaN;
  let through = false;
  let lateHits = 0;
  const frames = Math.round((SETTLE_S + sc.seconds) / FRAME_S);
  const startedBehind = sc.b.z < sc.a.z;
  for (let i = 0; i < frames; i++) {
    nowMs += FRAME_S * 1000;
    const t = i * FRAME_S - SETTLE_S;
    const [aimA, aimB] =
      t < 0
        ? [
            { speedMs: sc.a.speedMs, x: sc.a.x },
            { speedMs: sc.a.speedMs, x: sc.b.x },
          ]
        : sc.aims(t, A, B);
    A.step(aimA, steerSign, t);
    B.step(aimB, steerSign, t);
    if (nowMs - lastSend >= 1000 / hz - 0.5) {
      lastSend = nowMs;
      seq++;
      for (const [from, to] of [[A, B], [B, A]] as const) {
        const pkt: NetworkVehiclePacket = { ...from.packet(), peerId: from.id, timestampMs: nowMs, seq };
        queue.push({ at: nowMs + delayMs + (rng() - 0.5) * 20, to, pkt });
      }
    }
    for (let k = 0; k < queue.length; ) {
      if (queue[k].at > nowMs) {
        k++;
        continue;
      }
      queue[k].to.mp.ingestPacket(queue[k].pkt, false, queue[k].at);
      queue.splice(k, 1);
    }
    for (const page of [A, B]) {
      const other = page === A ? "B" : "A";
      const peers = page.mp.update(nowMs, { ...page.packet() }).filter((p) => p.peerId === other);
      page.meet(nowMs, peers);
    }
    if (i === Math.round(1 / FRAME_S)) restY = A.own.y;
    if (t >= 0) {
      for (const page of [A, B]) {
        const v = Math.hypot(page.own.vx, page.own.vz);
        minSpeed = Math.min(minSpeed, v);
        maxSpeed = Math.max(maxSpeed, v);
        maxYaw = Math.max(maxYaw, Math.abs(page.own.yaw));
        maxHeight = Math.max(maxHeight, Math.abs(page.own.y - restY));
      }
      // Passed through: the car behind came out ahead in the same lane
      if (startedBehind && Math.abs(A.own.x - B.own.x) < 1 && B.own.z > A.own.z) through = true;
    }
    if (t > sc.seconds - 2) lateHits += [A, B].reduce((n, p) => n + p.hits.filter((h) => h.t === t).length, 0);
  }
  const gap = Math.hypot(A.own.x - B.own.x, A.own.z - B.own.z);
  const hits = [...A.hits, ...B.hits];
  const ghostly = hits.filter((h) => !h.atIt).length;
  const hardest = hits.reduce((m, h) => Math.max(m, h.impactMs), 0);
  const label = `${sc.name}, ${delayMs} ms at ${hz} Hz`;
  console.log(
    `      ${label}: contacts ${A.hits.length}+${B.hits.length} (hardest ${hardest.toFixed(1)} m/s), speed ${minSpeed.toFixed(1)}-${maxSpeed.toFixed(1)}, yaw ${maxYaw.toFixed(2)}, height ${maxHeight.toFixed(2)} m, end gap ${gap.toFixed(1)} m`
  );
  check(`${label}: the cars touch`, hits.length > 0);
  check(`${label}: neither is thrown`, minSpeed >= sc.speed[0] && maxSpeed <= sc.speed[1] && maxYaw <= sc.yaw && maxHeight < 0.3);
  check(`${label}: they don't stick or pass through`, lateHits === 0 && !through && gap > 2.2, `late contacts ${lateHits}, through ${through}`);
  check(`${label}: hit only by a car that is there on its own screen`, ghostly === 0, `${ghostly} of ${hits.length}`);
  A.dispose();
  B.dispose();
}

async function main(): Promise<void> {
  glue = (await import(pathToFileURL(path.join(ROOT, "public/wasm/st/lc-sim-st.js")).href)) as Glue;
  glue.initSync({ module: readFileSync(path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm")) });
  const steerSign = steerSignOf();
  for (const sc of SCENARIOS) {
    for (const delayMs of [40, 100, 200]) run(sc, delayMs, STATE_SEND_HZ, steerSign);
    run(sc, 100, RACE_SERVER_STATE_SEND_HZ, steerSign);
  }
  console.log(failures ? `\n${failures} of ${checks} V4 online contact checks failed.` : `\nAll ${checks} V4 online contact checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
