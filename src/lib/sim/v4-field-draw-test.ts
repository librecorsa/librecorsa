/**
 * An AI race's cars as drawn on V4, frame by frame (node --import tsx src/lib/sim/v4-field-draw-test.ts): the real
 * `V4AiField` fed by a made-up stream of V4 poses from a worker that is on time, late, in batches or slower than real
 * time, shown at 60, 90 and 120 Hz. Every AI car moves on every frame and stays beside the player's own drawn car. The
 * page's frame is modelled as drive-session.ts runs it: the race's time read, the command sent and the poses polled,
 * the field updated, the player's late pose read and the field's cars placed again. On RISE Motordrome's track data
 * (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { aiDriversFor } from "./ai-opponents";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { TrackEnvironment } from "./track-environment";
import { V4AiField, type V4FieldLinkLike } from "./v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort, type V4FieldPose } from "./v4-field-car";
import { V4SimClock } from "./v4-sim-clock";
import { MAX_COMMAND_DT_S } from "./transport/wasm-sim-worker";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const id = "rwanda_official";
setActiveTrack(id, JSON.parse(readFileSync(new URL(`../../../public/tracks/${id}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);

// The cars' made-up paths, by sim time: 0 the player and 1 beside it, straight at 70 m/s; 2 in an 80 m bend at 40 m/s
const origin = track.getSampleAtDistance(0);
const tl = Math.hypot(origin.tangent.x, origin.tangent.z);
const DX = origin.tangent.x / tl;
const DZ = origin.tangent.z / tl;
const SPEED = [70, 70, 40];
const BEND_R = 80;
interface Where {
  x: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  yawRate: number;
}
/** What a test adds to car 1's pose: along its way and sideways (m) */
const bump = { along: 0, side: 0 };
function pathAt(slot: number, t: number): Where {
  const v = SPEED[slot];
  const yaw0 = Math.atan2(DX, DZ);
  if (slot === 2) {
    const a = (v * t) / BEND_R;
    const yaw = yaw0 + a;
    const cx = origin.position.x + Math.cos(yaw0) * BEND_R;
    const cz = origin.position.z - Math.sin(yaw0) * BEND_R;
    return { x: cx - Math.cos(yaw) * BEND_R, z: cz + Math.sin(yaw) * BEND_R, yaw, vx: Math.sin(yaw) * v, vz: Math.cos(yaw) * v, yawRate: v / BEND_R };
  }
  const side = slot === 1 ? 2.5 + bump.side : 0;
  const d = v * t + (slot === 1 ? bump.along : 0);
  return { x: origin.position.x + DX * d + DZ * side, z: origin.position.z + DZ * d - DX * side, yaw: yaw0, vx: DX * v, vz: DZ * v, yawRate: 0 };
}

/** The way car `slot`'s path goes at (x, z) */
function tangentAt(slot: number, x: number, z: number): { x: number; z: number } {
  if (slot !== 2) return { x: DX, z: DZ };
  const yaw0 = Math.atan2(DX, DZ);
  const tx = z - (origin.position.z - Math.sin(yaw0) * BEND_R);
  const tz = -(x - (origin.position.x + Math.cos(yaw0) * BEND_R));
  const l = Math.hypot(tx, tz);
  return { x: tx / l, z: tz / l };
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const newPose = (): Mutable<V4FieldPose> => ({
  valid: true,
  flags: 0,
  pos: new Float64Array(3),
  quat: new Float64Array([0, 0, 0, 1]),
  vel: new Float32Array(3),
  yawRate: 0,
  steerAngle: 0,
  speedKmh: 0,
  rpm: 8000,
  throttle: 1,
  brake: 0,
  gear: 4,
  wheelSpinRad: new Float32Array(4),
  wheelHubY: new Float32Array([NaN, NaN, NaN, NaN]),
});

type Worker = { name: string; batchS?: number; lateThird?: boolean; rate?: number };
const WORKERS: Worker[] = [
  { name: "steady" },
  { name: "3rd late", lateThird: true },
  { name: "batch 33", batchS: 0.033333 },
  { name: "batch 50", batchS: 0.05 },
  { name: "batch 100", batchS: 0.1 },
  { name: "80 % speed", rate: 0.8 },
];
const STEP_S = 0.002;
/** As the page: the lead's cap, the commands remembered (a command's most time is the worker's own `MAX_COMMAND_DT_S`) */
const LEAD_MAX_S = 0.05;
const REMEMBERED = 16;

/** A publish: the sim time of its poses, what the page had sent up to its command, and that command's frame */
interface Publish {
  atS: number;
  simS: number;
  upToS: number;
  carryS: number;
  frame: number;
}

/** The page and its worker: the command path, the publishes the page can see, and the lead the session works out */
class Rig {
  readonly poses = [newPose(), newPose(), newPose()];
  private seen: Publish | null = null;
  private readonly queue: Publish[] = [];
  private pendingS = 0;
  private pendingUpToS = 0;
  private pendingFrame = -1;
  private running: Publish | null = null;
  private doneAtS = 0;
  private runs = 0;
  private batch = -1;
  private simS = 0;
  private carryS = 0;
  private sentS = 0;
  private frame = 0;
  private nowS = 0;
  private leadNow = 0;
  hz = 60;
  worker: Worker = WORKERS[0];
  /** No stream yet: the cars stand where the field put them (the grid) */
  streaming = false;

  send(dtS: number): void {
    this.frame++;
    this.sentS += Math.min(dtS, MAX_COMMAND_DT_S);
    this.pendingS = Math.min(MAX_COMMAND_DT_S, this.pendingS + dtS);
    this.pendingUpToS = this.sentS;
    this.pendingFrame = this.frame;
  }

  /** The worker up to wall time `toS` */
  run(toS: number): void {
    for (; this.nowS <= toS; this.nowS += 0.00025) {
      if (this.running && this.nowS >= this.doneAtS) {
        const late = this.worker.lateThird && this.runs % 3 === 0 ? 1 / this.hz : 0;
        this.queue.push({ ...this.running, atS: this.nowS + late });
        this.running = null;
      }
      if (this.running || this.pendingS <= 0) continue;
      const batchS = this.worker.batchS;
      if (batchS !== undefined) {
        const batch = Math.floor(this.nowS / batchS + 1e-6);
        if (batch === this.batch) continue;
        this.batch = batch;
      }
      this.carryS += this.pendingS;
      const steps = Math.floor(this.carryS / STEP_S + 1e-9);
      this.carryS -= steps * STEP_S;
      this.simS += steps * STEP_S;
      this.running = { atS: 0, simS: this.simS, upToS: this.pendingUpToS, carryS: this.carryS, frame: this.pendingFrame };
      this.doneAtS = this.nowS + (this.worker.rate ? this.pendingS / this.worker.rate : 0.004);
      this.pendingS = 0;
      this.runs++;
    }
  }

  /** The page polls the pose frames: the newest publish there is by now */
  poll(atS: number): void {
    while (this.queue.length > 0 && this.queue[0].atS <= atS) this.seen = this.queue.shift()!;
    const s = this.seen;
    if (!s) return;
    for (let slot = 0; slot < 3; slot++) {
      const w = pathAt(slot, s.simS);
      const p = this.poses[slot];
      (p.pos as Float64Array).set([w.x, origin.position.y, w.z]);
      (p.quat as Float64Array).set([0, Math.sin(w.yaw / 2), 0, Math.cos(w.yaw / 2)]);
      (p.vel as Float32Array).set([w.vx, 0, w.vz]);
      p.yawRate = w.yawRate;
      p.speedKmh = SPEED[slot] * 3.6;
    }
  }

  get hudSimS(): number {
    return this.seen ? this.seen.simS : NaN;
  }

  /** `takePoseLag` (v4-session-adapter.ts) */
  lead(): number {
    const s = this.seen;
    if (!s || this.frame - s.frame >= REMEMBERED) return 0;
    return Math.min(this.sentS - s.upToS + s.carryS, LEAD_MAX_S);
  }

  readonly link: V4FieldPort & V4FieldLinkLike & { relead(): void } = (() => {
    const rig = this;
    return {
      pose: (slot: number) => (rig.streaming && rig.seen ? (rig.poses[slot] ?? null) : null),
      get leadS() {
        return rig.leadNow;
      },
      place: () => undefined,
      capMs: new Float64Array(20).fill(NaN),
      biasM: new Float64Array(20).fill(NaN),
      frame: () => void (rig.leadNow = rig.lead()),
      relead: () => void (rig.leadNow = rig.lead()),
      dispose: () => undefined,
      setHold: () => undefined,
      recoverable: () => false,
      carFlags: new Uint32Array(20),
      carFuelKg: new Float32Array(20).fill(20),
      onIncident: null,
      retire: () => undefined,
      setDriver: () => undefined,
      snapshotSlots: 0,
      pits: "lacking" as const,
      carPitState: new Uint8Array(20),
      pitRequest: () => false,
      pitCancel: () => undefined,
      snapshotSave: () => undefined,
      snapshotHeld: () => false,
      snapshotRestore: () => false,
    };
  })();
}

interface Peer {
  position: { x: number; y: number; z: number };
}
/** The field as the page drives it (the draw's second read and the frame's wall time are not on every build) */
type DrawnField = V4AiField & { drawnFrameMs?: number; redrawLate?(): void };
/** A frame's update, at page time `nowMs` */
function update(field: DrawnField, dtS: number, nowMs: number): void {
  field.drawnFrameMs = nowMs;
  field.update(dtS);
}

function race(hz: number, worker: Worker) {
  const rig = new Rig();
  rig.hz = hz;
  rig.worker = worker;
  const base = createAmgGt3Sim(track, null);
  const player = V4FieldPlayerCar.ofPlayer(base, rig.link, base, () => undefined);
  const cars = [1, 2].map((slot) => V4FieldCar.of(base, slot, rig.link));
  const field = new V4AiField(rig.link, track, player, aiDriversFor(2), new TrackEnvironment(track), cars, 80, { info: () => undefined }, 7) as DrawnField;
  field.startRace(true);
  const inner = field as unknown as { phase: string; cars: { ai: { slot?: number } | null; peer: Peer }[] };
  const dt = 1 / hz;
  let nowMs = 1000;
  for (let i = 0; i < hz * 30 && inner.phase !== "racing"; i++) update(field, dt, (nowMs += dt * 1000));
  rig.streaming = true;
  const peers = [1, 2].map((slot) => inner.cars.find((c) => c.ai?.slot === slot)!.peer);
  const clock = new V4SimClock(0.25);
  let hudSimS = NaN;
  let k = 0;
  const player0 = { x: 0, z: 0 };
  /** One page frame; the drawn places of the player's car and the two AI cars after it */
  const frame = (gapS = 0) => {
    const t = k * dt;
    k++;
    rig.run(t - 0.0005);
    const simDtS = clock.frameDt(hudSimS, dt);
    rig.send(dt);
    rig.run(t + 0.0005);
    rig.poll(t + 0.0005);
    nowMs += (dt + gapS) * 1000;
    update(field, simDtS, nowMs);
    hudSimS = rig.hudSimS;
    rig.run(t + 0.6 * dt);
    rig.poll(t + 0.6 * dt);
    field.redrawLate?.();
    const p = rig.poses[0];
    const lead = rig.lead();
    player0.x = p.pos[0] + p.vel[0] * lead;
    player0.z = p.pos[2] + p.vel[2] * lead;
    return [player0, peers[0].position, peers[1].position] as const;
  };
  return { rig, field, frame, peers, raceTimeS: () => (field as unknown as { raceTimeS: number }).raceTimeS };
}

interface Measure {
  worst: number;
  rms: number;
  back: number;
  relWorst: number;
  relRms: number;
  /** Furthest the car was drawn from where it is at the instant the player's car is drawn at (m) */
  skew: number;
}
/** Per frame over 4 s: how far each car moved against its speed × the frame, and the same against the player's */
function measure(hz: number, worker: Worker): Measure[] {
  const r = race(hz, worker);
  const dt = 1 / hz;
  for (let i = 0; i < hz; i++) r.frame();
  const prev = r.frame().map((p) => ({ x: p.x, z: p.z }));
  const out = [0, 1, 2].map(() => ({ worst: 0, rms: 0, back: 0, relWorst: 0, relRms: 0, skew: 0 }));
  const n = 4 * hz;
  for (let i = 0; i < n; i++) {
    const now = r.frame();
    const d = now.map((p, c) => ({ x: p.x - prev[c].x, z: p.z - prev[c].z }));
    // The truth: speed × the frame, the way the car's path goes where it is drawn
    const want = now.map((p, c) => {
      const t = tangentAt(c, (p.x + prev[c].x) / 2, (p.z + prev[c].z) / 2);
      return { x: t.x * SPEED[c] * dt, z: t.z * SPEED[c] * dt };
    });
    const shownS = ((now[0].x - origin.position.x) * DX + (now[0].z - origin.position.z) * DZ) / SPEED[0];
    for (let c = 0; c < 3; c++) {
      const there = pathAt(c, shownS);
      out[c].skew = Math.max(out[c].skew, Math.hypot(now[c].x - there.x, now[c].z - there.z));
      const len = Math.hypot(want[c].x, want[c].z);
      const along = (d[c].x * want[c].x + d[c].z * want[c].z) / len;
      const err = along - len;
      const rel = Math.hypot(d[c].x - d[0].x - (want[c].x - want[0].x), d[c].z - d[0].z - (want[c].z - want[0].z));
      const m = out[c];
      m.worst = Math.max(m.worst, Math.abs(err));
      m.rms += (err * err) / n;
      if (along < -1e-3) m.back++;
      m.relWorst = Math.max(m.relWorst, rel);
      m.relRms += (rel * rel) / n;
      prev[c].x = now[c].x;
      prev[c].z = now[c].z;
    }
  }
  for (const m of out) {
    m.rms = Math.sqrt(m.rms);
    m.relRms = Math.sqrt(m.relRms);
  }
  return out;
}

// 1. The table, and what it has to stay under
{
  const f = (v: number) => v.toFixed(3).padStart(6);
  const cells = (m: Measure) => `${f(m.worst)} ${f(m.rms)} ${String(m.back).padStart(4)} ${f(m.relWorst)} ${f(m.relRms)} ${f(m.skew)}`;
  console.log("Per displayed frame, metres: the drawn car's movement less speed × frame time");
  console.log("                | player: worst rms back | AI 70 m/s straight: worst rms back, beside the player: worst rms skew | AI 40 m/s bend: the same");
  const rows: { worker: Worker; hz: number; m: Measure[] }[] = [];
  for (const worker of WORKERS) {
    for (const hz of [60, 90, 120]) {
      const m = measure(hz, worker);
      rows.push({ worker, hz, m });
      console.log(`${worker.name.padEnd(10)} ${String(hz).padStart(3)} Hz | ${f(m[0].worst)} ${f(m[0].rms)} ${String(m[0].back).padStart(4)} | ${cells(m[1])} | ${cells(m[2])}`);
    }
  }
  for (const { worker, hz, m } of rows) {
    const at = `1. ${worker.name}, ${hz} Hz`;
    check(`${at}: the car beside the player's moves with it (within 5 cm a frame)`, m[1].relWorst < 0.05, m[1].relWorst.toFixed(3));
    const skew = Math.max(m[1].skew, m[2].skew);
    check(`${at}: every AI car is drawn at the player's instant (within 10 cm)`, skew < 0.1, skew.toFixed(3));
    const extra = Math.max(m[1].worst, m[2].worst) - m[0].worst;
    check(`${at}: and no more unevenly than the player's own`, extra < 0.05, extra.toFixed(3));
  }
}

// 2. A frame V4 has not stepped in moves the drawn cars and nothing of the race
{
  const r = race(120, WORKERS[0]);
  for (let i = 0; i < 240; i++) r.frame();
  const state = () =>
    JSON.stringify([
      r.raceTimeS(),
      // (the player's stand-in takes V4's car 0 on every frame)
      (r.field as unknown as { cars: { ai: unknown; distM: number; prevS: number; biasM: number; sim: { sMeters: number } }[] }).cars.filter((c) => c.ai).map((c) => [c.distM, c.prevS, c.biasM, c.sim.sMeters]),
    ]);
  const before = state();
  const at = r.peers[0].position.x;
  const z = r.peers[0].position.z;
  r.rig.send(1 / 120);
  update(r.field, 0, 1000 + 1e7);
  check("2. update(0): the drawn car is carried on", Math.hypot(r.peers[0].position.x - at, r.peers[0].position.z - z) > 0.4);
  check("2. ...the race's clock, distances and cars stand", state() === before);
}

// 3. One car's own jump is let out over some frames, along the road only; a placement or a gap is taken at once
{
  const along = () => {
    const p = r.peers[0].position;
    const me = r.rig.poses[0];
    const meX = me.pos[0] + me.vel[0] * r.rig.lead();
    const meZ = me.pos[2] + me.vel[2] * r.rig.lead();
    return { along: (p.x - meX) * DX + (p.z - meZ) * DZ, side: (p.x - meX) * DZ - (p.z - meZ) * DX - 2.5 };
  };
  const r = race(120, WORKERS[0]);
  for (let i = 0; i < 240; i++) r.frame();
  bump.along = 0.8;
  r.frame();
  const first = along();
  check("3. 0.8 m along: not taken in one frame", first.along > 0.02 && first.along < 0.3, first.along.toFixed(3));
  for (let i = 0; i < 40; i++) r.frame();
  check("3. ...and all of it a third of a second on", Math.abs(along().along - 0.8) < 0.02, along().along.toFixed(3));
  bump.side = 0.6;
  r.frame();
  check("3. 0.6 m sideways: drawn within 5 cm of it at once", Math.abs(along().side - 0.6) <= 0.0501, along().side.toFixed(3));
  for (let i = 0; i < 40; i++) r.frame();
  bump.along = 5;
  r.frame();
  check("3. 4.2 m along: never more than 1 m behind its pose", along().along >= 4 - 1e-3 && along().along < 5, along().along.toFixed(3));
  for (let i = 0; i < 60; i++) r.frame();
  bump.along = 40;
  r.frame();
  check("3. 35 m (a teleport, a tow): at once", Math.abs(along().along - 40) < 1e-3, along().along.toFixed(3));
  bump.along = 40.8;
  r.frame(2);
  check("3. after a gap in the drawing (a pause, a replay): at once", Math.abs(along().along - 40.8) < 1e-3, along().along.toFixed(3));
  bump.along = 41.6;
  const car = (r.field as unknown as { cars: { ai: V4FieldCar | null }[] }).cars.find((c) => c.ai?.slot === 1)!.ai!;
  car.teleportToDistance(0, 70);
  r.frame();
  check("3. a car the field places again: at once", Math.abs(along().along - 41.6) < 1e-3, along().along.toFixed(3));
  bump.along = bump.side = 0;
}

console.log(failures === 0 ? `\nAll ${checks} V4 field draw checks passed.` : `\n${failures} of ${checks} V4 field draw checks failed.`);
process.exit(failures === 0 ? 0 : 1);
