/**
 * A lap V4 drove reaches the board (cloudflare/api/lap-check.ts `checkLap`): its place, its clock, its sectors and its
 * recording are of one moment.
 *
 * The drawn car is V4's published pose carried ahead to the frame's time (up to 50 ms), and the lead changes from frame
 * to frame. Laps were timed and recorded from that pose with the clock of another moment (the HUD frame's), so the
 * positions leapt ("Positions imply a speed above 420 km/h") and the lap time was off; and a car with flaps took its
 * sector times from the sim's own lap clock beside the page's lap time ("Sector times do not add up to the lap time"),
 * its first timed lap lost without a word where the last sector had not arrived.
 *
 * Here the real adapter, pose reader, HUD runtime, lap clock, lap recorder and server check run against a stand-in
 * worker that steps at 500 Hz and lands each frame's command before, during or after the page's draw of it.
 *
 *  1. The rig: a page that times and records the drawn pose with the HUD's clock is refused (today's bug, kept here)
 *  2. LC25, LC26 and F1 2007 over frames of 8 to 50 ms: every lap passes lap-plausibility.ts and `checkLap`, its time is
 *     the sim's to 1 ms, its sectors add up, every recorded position is where the car was at its time, and the car is
 *     drawn where it was before. The sim sends sector times of its own (a car with flaps; the F1 2007, without them, as
 *     after a car with flaps or a race: the sim keeps the track it was given)
 *  3. The first timed lap after an out lap and after a race start is recorded and taken (the recorder dropped it without
 *     a word when the sim's last sector had not arrived)
 *  4. The page (drive-session.ts) does it that way
 *
 *   npx tsx scripts/verify/verify-v4-lap-upload.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "three/webgpu";
import * as THREE from "three";
import { checkLap } from "../../cloudflare/api/lap-check";
import { SabHudRuntime } from "../../src/components/hud/sab-hud-source";
import { lapPlausibilityProblem } from "../../src/lib/sim/lap-plausibility";
import { V4RenderBridge } from "../../src/lib/render/v4-sab-bridge";
import { LapRecorder, type CompletedLap } from "../../src/lib/sim/lap-recorder";
import { lapPhysicsVersion, type LapRecording } from "../../src/lib/sim/lap-types";
import { CarPoseFrame, HudFrame, InputCommand, InputCommandView, POSE_FLAG, SimSharedBufferView } from "../../src/lib/sim/transport/abi";
import { V4LapClock } from "../../src/lib/sim/v4-lap-clock";
import { v4LapMark } from "../../src/lib/sim/v4-realism";
import type { V4DriveController } from "../../src/lib/v4-drive-controller";
import { V4PlaySession } from "../../src/lib/v4-session-adapter";
import type { CarTelemetry, VehicleModelId } from "../../src/types/f1";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
  if (!ok) failures++;
}

const TRACK = "spielberg";
/** The circle's lap: the shipped circuit's own length, which the board holds a lap to */
const L = (JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string; lengthM: number }[]).find((t) => t.id === TRACK)!.lengthM;
const R = L / (2 * Math.PI);
const SECTORS: [number, number] = [L / 3, (2 * L) / 3];
const DT = 0.002;
/** Where the car starts: this far before the line for an out lap (m), or this far past it on a grid ahead of the line */
const RUN_UP_M = 300;
const AHEAD_M = 150;

/** The car's distance from where it started, and its speed, at sim time `t`: 270 to 310 km/h */
const V0 = 80, V1 = 6, W = (2 * Math.PI) / 11;
const distM = (t: number): number => V0 * t + (V1 / W) * Math.sin(W * t);
const speedMs = (t: number): number => V0 + V1 * Math.cos(W * t);
const posAt = (s: number): [number, number, number] => [R * Math.cos(s / R), 0, R * Math.sin(s / R)];
/** When the car has covered `d` metres (s) */
function timeAt(d: number): number {
  let t = d / V0;
  for (let i = 0; i < 40; i++) t -= (distM(t) - d) / speedMs(t);
  return t;
}
/** The sim's own lap and sector times (ms) of the lap driven from `fromM` of the car's distance */
function truth(fromM: number): { lap: number; sectors: number[] } {
  const t = [0, SECTORS[0], SECTORS[1], L].map((s) => timeAt(fromM + s));
  return { lap: (t[3] - t[0]) * 1000, sectors: [(t[1] - t[0]) * 1000, (t[2] - t[1]) * 1000, (t[3] - t[2]) * 1000] };
}

/** The circuit as the page projects onto it: the distance along the circle and the offset off it */
const circle = {
  totalLengthM: L,
  projectWorldToTrackInto(x: number, z: number, out: { s: number; lateralOffset: number }): void {
    out.s = ((Math.atan2(z, x) * R) % L + L) % L;
    out.lateralOffset = R - Math.hypot(x, z);
  },
};

/** The worker: 500 Hz, one publish of the pose and then the HUD a command */
class Sim {
  steps = 0;
  private carry = 0;
  private tick = 0;
  private readonly queue: { dt: number; wall: number }[] = [];
  /** The sim's own lap clock, as lc-ai's: sector times sent in the HUD frame (a car with flaps) */
  private prevS = NaN;
  private sectorStartS = NaN;
  private readonly sectorMs = [0, 0, 0];
  private sectorMask = 0;

  constructor(readonly view: SimSharedBufferView, private readonly ownSectors: boolean, readonly startS: number, stale: boolean) {
    // (what a car or a race before left in the sim's clock)
    if (ownSectors && stale) {
      this.sectorMs.fill(30_000);
      this.sectorMask = 7;
    }
  }

  /** The car's place along the lap at sim time `t` (m) */
  lapS(t: number): number {
    return (((this.startS + distM(t)) % L) + L) % L;
  }

  /** When set, a command is run as it is sent */
  atOnce = false;

  command(dt: number, wall: number): void {
    this.queue.push({ dt, wall });
    if (this.atOnce) this.run();
  }

  private lapClock(): void {
    const s = this.lapS(this.steps * DT);
    const prev = this.prevS;
    this.prevS = s;
    if (!(prev >= 0)) return;
    const now = this.steps * DT;
    const at = (gate: number): number | null => {
      const ahead = (gate - prev + L) % L;
      const step = (s - prev + L) % L;
      return ahead > 0 && ahead <= step ? now - DT + (DT * ahead) / step : null;
    };
    const record = (i: number, t: number): void => {
      this.sectorMs[i] = (t - this.sectorStartS) * 1000;
      this.sectorMask |= 1 << i;
      this.sectorStartS = t;
    };
    const line = at(0);
    if (line !== null) {
      if (this.sectorStartS >= 0) record(2, line);
      this.sectorStartS = line;
      return;
    }
    if (!(this.sectorStartS >= 0)) return;
    for (let i = 0; i < 2; i++) {
      const t = at(SECTORS[i]);
      if (t !== null) record(i, t);
    }
  }

  /** Runs `n` of the waiting commands, publishing after each */
  run(n = Infinity): void {
    const view = this.view;
    for (let k = 0; k < n && this.queue.length > 0; k++) {
      const { dt, wall } = this.queue.shift()!;
      this.carry += dt;
      const steps = Math.floor(this.carry / DT + 1e-9);
      this.carry = Math.max(0, this.carry - steps * DT);
      for (let i = 0; i < steps; i++) {
        this.steps++;
        if (this.ownSectors) this.lapClock();
      }
      const t = this.steps * DT;
      const s = this.lapS(t);
      const v = speedMs(t);
      const [x, y, z] = posAt(s);
      const a = s / R;
      let slot = view.backSlot("pose");
      let base = view.poseOffset(slot, 0);
      const P = CarPoseFrame.f;
      const dv = view.view;
      [x, y, z].forEach((value, i) => dv.setFloat64(base + P.pos.offset + 8 * i, value, true));
      // (heading along the circle: a turn about the up axis)
      [0, Math.sin(-a / 2), 0, Math.cos(-a / 2)].forEach((value, i) => dv.setFloat64(base + P.quat.offset + 8 * i, value, true));
      [-Math.sin(a) * v, 0, Math.cos(a) * v].forEach((value, i) => dv.setFloat32(base + P.vel.offset + 4 * i, value, true));
      dv.setFloat32(base + P.yaw_rate.offset, -v / R, true);
      dv.setFloat32(base + P.speed_kmh.offset, v * 3.6, true);
      dv.setFloat32(base + P.throttle.offset, 1, true);
      dv.setInt8(base + P.gear.offset, 7);
      dv.setUint32(base + P.flags.offset, POSE_FLAG.VALID | POSE_FLAG.PLAYER, true);
      view.publish("pose", slot);
      slot = view.backSlot("hud");
      base = view.hudOffset(slot);
      const H = HudFrame.f;
      dv.setUint32(base + H.tick_seq.offset, ++this.tick, true);
      dv.setFloat64(base + H.sim_time_s.offset, t, true);
      dv.setFloat64(base + H.wall_ms.offset, wall, true);
      dv.setFloat32(base + H.speed_kmh.offset, v * 3.6, true);
      dv.setFloat32(base + H.throttle.offset, 1, true);
      dv.setUint32(base + H.sector_times_ms_valid.offset, this.sectorMask, true);
      for (let i = 0; i < 3; i++) dv.setFloat32(base + H.sector_times_ms.offset + 4 * i, this.sectorMs[i], true);
      view.publish("hud", slot);
    }
  }
}

/** The drive controller as the adapter uses it, over the stand-in worker */
class Drive {
  readonly view = SimSharedBufferView.create(true);
  readonly failed = null;
  readonly backend = "wasm-st";
  readonly sabHud: SabHudRuntime;
  readonly coordinator: { bridge: V4RenderBridge; trackFlux: null };
  readonly sim: Sim;
  private readonly cmd: InputCommandView;
  constructor(base: CarTelemetry, ownSectors: boolean, startS: number, stale: boolean) {
    this.sabHud = new SabHudRuntime(this.view, base, { scheduler: null });
    this.coordinator = { bridge: new V4RenderBridge(this.view), trackFlux: null };
    this.sim = new Sim(this.view, ownSectors, startS, stale);
    this.cmd = new InputCommandView(this.view.view, this.view.cmdOffset(0));
  }
  get transport() {
    return { view: this.view };
  }
  async start() {
    return { backend: "wasm-st", requested: "wasm-st" };
  }
  async loadTrack() {}
  async initTrackEvolution() {}
  async registerCarConfigJson() {}
  async applySetup() {}
  async spawnCar() {}
  async sessionInput() {
    return true;
  }
  async fieldCall() {
    return { applied: false, result: null };
  }
  async setDriverAids() {
    return false;
  }
  sendInput(write: (c: InputCommandView) => void): boolean {
    const at = this.view.cmdOffset(this.view.nextCommandSlot());
    write(this.cmd.at(at));
    this.view.commitCommand();
    const F = InputCommand.f;
    this.sim.command(this.view.view.getFloat64(at + F.frame_dt_s.offset, true), this.view.view.getFloat64(at + F.wall_ms.offset, true));
    return true;
  }
  tick() {
    this.coordinator.bridge.pollPoses();
    this.sabHud.poll();
    return { posesUpdated: true, fluxUpdated: false, hudUpdated: true };
  }
  async dispose() {}
}

/** When the worker runs a frame's command, against the page's frame */
const BEFORE_TICK = 0, BEFORE_DRAW = 1, AFTER_DRAW = 2, BEHIND = 3, MID_READ = 4;

interface Run {
  laps: CompletedLap[];
  /** The sim's own times of each of `laps` */
  truths: { lap: number; sectors: number[] }[];
  /** Each recorded lap's largest distance between a recorded position and the car at that time (m) */
  offM: number[];
  /** The drawn car against the published pose carried by its lead, and the HUD's distance against the drawn car's (m) */
  drawnM: number;
  hudM: number;
  frames: number;
}

/** The page's module for the lap's reading (the fix): the test runs the page without it where it is not there */
const readingFile = path.resolve("src/lib/v4-lap-reading.ts");
type Reading = {
  readonly has: boolean;
  readonly distanceM: number;
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  take(v4: V4PlaySession, track: typeof circle, hintS: number): boolean;
};
let readingModule: { V4LapReading: new () => Reading } | null = null;

interface Drove {
  vehicle: VehicleModelId;
  /** Laps to the flag, after the out lap (or the race's start) */
  laps: number;
  /** The page as it is (false: the drawn pose and the HUD's clock) */
  byPose: boolean;
  /** The sim sends sector times of its own */
  ownSectors: boolean;
  /** ... and has timed a car before this drive (a sim keeps the track it was given: after a race, or a car with flaps) */
  stale?: boolean;
  /** A race's start on a grid ahead of the line: the first crossing ends lap 1, which never counts */
  aheadGrid?: boolean;
}

/** Drives, the page frame by frame as drive-session.ts runs it */
async function drive({ vehicle, laps: timedLaps, byPose, ownSectors, stale = false, aheadGrid = false }: Drove): Promise<Run> {
  const startS = aheadGrid ? AHEAD_M : L - RUN_UP_M;
  /** The car's distance at the `n`th crossing of the line (n from 1) */
  const lineM = (n: number): number => (L - startS) + (n - 1) * L;
  const base = { speedKmh: 0, speedMs: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 0, steering: 0, runId: 0 } as unknown as CarTelemetry;
  const d = new Drive(base, ownSectors, startS, stale);
  const clock = new V4LapClock({ lapLengthM: L, sectorStartsM: SECTORS });
  const play = (await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: TRACK,
    car: () => ({ vehicle, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0, chassis: {} as never }),
    colliders: () => ({ ground: {} as never, walls: null }),
    log: { info: () => undefined, warn: (m: unknown) => void console.log(`      warn: ${String(m)}`) },
    controller: d as unknown as V4DriveController,
    onSabHud: (hud) => hud?.setLapClock(clock),
  }))!;
  play.setHudDriving(true);
  if (aheadGrid) clock.startAfresh(true);
  play.frame({}, 1 / 60, 0);
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
  d.sim.run();

  const reading = byPose && readingModule ? new readingModule.V4LapReading() : null;
  const recorder = new LapRecorder({ trackLengthM: L, turns: [], trackId: TRACK, vehicle, driverName: "Test", driverCode: "TST" });
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const onLap = { s: 0, lateralOffset: 0 };
  const visualBase = { telemetry: base, maxSteerAngleRad: 0.4 };
  const run: Run = { laps: [], truths: [], offM: [], drawnM: 0, hudM: 0, frames: 0 };
  let tel: CarTelemetry | null = null;
  let wall = 1000;
  // A fixed seed: the same frames every run
  let seed = 7;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const bridge = d.coordinator.bridge;
  const poll = bridge.pollPoses.bind(bridge);
  let midRead = false;
  bridge.pollPoses = () => {
    const moved = poll();
    // (the worker publishes between the page's read of the pose and its read of the HUD)
    if (midRead) {
      midRead = false;
      d.sim.run();
    }
    return moved;
  };
  const total = lineM(aheadGrid ? timedLaps : timedLaps + 1) + 200;
  while (distM(d.sim.steps * DT) < total && run.frames < 40_000) {
    run.frames++;
    const dt = 0.008 + 0.042 * random();
    wall += dt * 1000;
    // The frame's top: the recorder takes the last frame's car
    if (tel !== null && (reading === null || reading.has)) {
      const done = recorder.update({
        telemetry: tel,
        position: reading ? reading.position : pos,
        quaternion: reading ? reading.quaternion : quat,
        conditions: {
          assists: "pro",
          compound: "medium",
          surface: "dry",
          realism: "full",
          physicsVersion: lapPhysicsVersion(vehicle, TRACK),
          autopilot: false,
          ...v4LapMark(true),
        },
        input: null,
      });
      if (done) run.laps.push(done);
    }
    const r = random();
    const mode = r < 0.25 ? BEFORE_TICK : r < 0.55 ? BEFORE_DRAW : r < 0.8 ? AFTER_DRAW : r < 0.96 ? BEHIND : MID_READ;
    // (the command of this frame is queued by `frame`: what was waiting before it runs first, except when behind)
    if (mode !== BEHIND) d.sim.run();
    d.sim.atOnce = mode === BEFORE_TICK;
    play.frame({ throttle: 1 }, dt, wall);
    if (mode === BEFORE_DRAW) d.sim.run();
    midRead = mode === MID_READ;
    const drawn = play.drawnPose(pos, quat);
    midRead = false;
    if (!drawn) continue;
    circle.projectWorldToTrackInto(pos.x, pos.z, onLap);
    const published = play.pose!;
    const lead = play.drawnLeadS;
    run.drawnM = Math.max(run.drawnM, Math.hypot(pos.x - (published.pos[0] + published.vel![0] * lead), pos.z - (published.pos[2] + published.vel![2] * lead)));
    reading?.take(play, circle, onLap.s);
    play.placeOnLap(onLap);
    run.hudM = Math.max(run.hudM, Math.abs(d.sabHud.getSnapshot().trackDistanceM - onLap.s));
    play.drawnVisuals(pos, quat, visualBase, null, dt);
    tel = play.drawnTelemetry() as CarTelemetry;
    if (reading?.has) tel.trackDistanceM = reading.distanceM;
  }
  await play.dispose();
  // Each recorded row against the car at its time
  for (const lap of run.laps) {
    const data = lap.recording.data;
    // (the crossing that began it: lap 1 is the first after the out lap, or after a grid ahead of the line the grid's)
    const began = aheadGrid ? lap.summary.lapNumber - 1 : lap.summary.lapNumber;
    const from = began > 0 ? timeAt(lineM(began)) : 0;
    run.truths.push(began > 0 ? truth(lineM(began)) : { lap: timeAt(lineM(1)) * 1000, sectors: [NaN, NaN, NaN] });
    let worst = 0;
    // (the closing row is taken past the line, at the time of its frame)
    for (let o = 0; o + 14 < data.length; o += 14) {
      const [x, , z] = posAt(d.sim.lapS(from + data[o]));
      worst = Math.max(worst, Math.hypot(data[o + 2] - x, data[o + 4] - z));
    }
    run.offM.push(worst);
  }
  return run;
}

const verdict = (rec: LapRecording): string => {
  const result = checkLap(JSON.parse(JSON.stringify(rec)));
  return result.ok ? "ok" : result.error;
};
/** Laps that count: a grid ahead of the line gives a short first one that never does */
const counted = (run: Run): number[] => run.laps.map((_, i) => i).filter((i) => run.laps[i].summary.valid);
const lapErrors = (run: Run): number[] => counted(run).map((i) => Math.abs(run.laps[i].recording.lapTimeMs - run.truths[i].lap));
const sumErrors = (run: Run): number[] => counted(run).map((i) => Math.abs(run.laps[i].recording.sectorTimesMs.reduce((a, b) => a + b, 0) - run.laps[i].recording.lapTimeMs));
const sectorErrors = (run: Run): number => Math.max(...counted(run).flatMap((i) => run.laps[i].recording.sectorTimesMs.map((ms, k) => Math.abs(ms - run.truths[i].sectors[k]))));
const worst = (values: number[]): number => (values.length ? Math.max(...values) : Infinity);

function lapsTaken(name: string, run: Run, vehicle: VehicleModelId, expected: number): void {
  const taken = counted(run);
  const plausible = taken.map((i) => lapPlausibilityProblem(run.laps[i].recording.data, { vehicle }) ?? "ok");
  const verdicts = taken.map((i) => verdict(run.laps[i].recording));
  check(`${name}: every timed lap is recorded, the first too`, taken.length === expected, `${taken.length} of ${expected}, in ${run.frames} frames`);
  check(`${name}: lap-plausibility.ts passes them`, plausible.length === expected && plausible.every((v) => v === "ok"), plausible.join(" | "));
  check(`${name}: the board takes them`, verdicts.length === expected && verdicts.every((v) => v === "ok"), verdicts.join(" | "));
  check(`${name}: the lap time is the sim's to 1 ms`, worst(lapErrors(run)) <= 1, lapErrors(run).map((e) => e.toFixed(1)).join(", "));
  check(`${name}: the sectors add up to the lap`, worst(sumErrors(run)) <= 1.5, sumErrors(run).join(", "));
  check(`${name}: each sector is the sim's to 1 ms`, taken.length > 0 && sectorErrors(run) <= 1, taken.length ? sectorErrors(run).toFixed(2) : "");
  check(`${name}: every recorded position is the car's at its time (20 cm)`, worst(taken.map((i) => run.offM[i])) <= 0.2, taken.map((i) => run.offM[i].toFixed(2)).join(", "));
}

async function main(): Promise<void> {
  if (existsSync(readingFile)) readingModule = await import(pathToFileURL(readingFile).href);

  console.log("1. the rig: the drawn pose timed by the HUD's clock");
  {
    const run = await drive({ vehicle: "amg-gt3", laps: 3, byPose: false, ownSectors: false });
    const verdicts = run.laps.map((l) => verdict(l.recording));
    check("three laps recorded", run.laps.length === 3, `${run.laps.length} laps in ${run.frames} frames`);
    check("and refused as the board refused players'", verdicts.length > 0 && verdicts.every((v) => v === "Positions imply a speed above 420 km/h"), verdicts.join(" | "));
  }

  console.log("2. the page's way, on a sim that sends sector times of its own and has timed a car before");
  for (const vehicle of ["lc25", "lc26", "f1-2007"] as const) {
    const run = await drive({ vehicle, laps: 3, byPose: true, ownSectors: true, stale: true });
    lapsTaken(vehicle, run, vehicle, 3);
    check(`${vehicle}: the car is drawn carried ahead as before, and the HUD's place is the drawn car's`, run.drawnM <= 1e-4 && run.hudM <= 1e-3, `${run.drawnM.toExponential(1)}, ${run.hudM.toExponential(1)}`);
  }
  lapsTaken("amg-gt3, no sectors from the sim", await drive({ vehicle: "amg-gt3", laps: 2, byPose: true, ownSectors: false }), "amg-gt3", 2);

  console.log("3. the first timed lap of a new sim: after an out lap, and after a race start");
  for (const vehicle of ["lc25", "lc26"] as const) lapsTaken(`${vehicle} after its out lap`, await drive({ vehicle, laps: 1, byPose: true, ownSectors: true }), vehicle, 1);
  // (lap 1 from the grid ahead of the line is short and never counts; lap 2 is the first timed one)
  lapsTaken("lc26 after a grid ahead of the line", await drive({ vehicle: "lc26", laps: 2, byPose: true, ownSectors: true, aheadGrid: true }), "lc26", 1);

  console.log("4. the page");
  {
    const page = readFileSync("src/lib/drive-session.ts", "utf8");
    const has = (pattern: RegExp): boolean => pattern.test(page);
    check("the reading is taken from the published pose at each draw", has(/v4LapAt\.take\(v4Play, track, v4OnLap\.s\);\s*v4Play\.placeOnLap\(v4OnLap\);/));
    check("the recorder takes that pose", has(/position: v4LapAt\.position,\s*quaternion: v4LapAt\.quaternion,/) && has(/v4Lap !== null && v4LapAt\.has;/));
    check("and that pose's distance along the lap", has(/v4CarTel\.trackDistanceM = v4LapAt\.distanceM;/));
    check("the ghost is drawn as far ahead as the car", has(/const lapNowS = v4Reads\(\) \? v4CarTel!\.currentLapTimeMs \/ 1000 \+ \(driving \? drawDtS : 0\) \+ \(v4Play\?\.drawnLeadS \?\? 0\)/));
  }
}

main().then(
  () => {
    console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
    process.exit(failures ? 1 : 0);
  },
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  }
);
