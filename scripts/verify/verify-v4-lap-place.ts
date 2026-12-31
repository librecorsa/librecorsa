/**
 * A session with no field still gives V4 the car's place on the lap (v4-session-adapter.ts `lapTrack`). V4 knows where a
 * car is on the lap from its AI track alone: without it no DRS or Straight Mode zone ever opens, a lap's energy is never
 * reset, and its tyres never find the road's rubber and marbles.
 *
 *  1. The page hands in the AI track and the car's racing line for every car
 *  2. V4PlaySession sends it once, before the spawn; not for a car without; a sim that refuses it still spawns the car
 *  3. On the real st build and RISE Motordrome (skipped where either is missing): the world the session set up opens the
 *     LC26's Straight Mode and the LC25's DRS in a zone
 *  4. A car changed to one with flaps while a field is placed: the session sends no second track, which would forget the
 *     field's lines, so every AI car gets its driver
 *  5. The racing line of the player's car, which the road's rubber lies along: with the AI track, before the spawn, again
 *     after a field's own track, and another car's once it is set up
 *
 *   npx tsx scripts/verify/verify-v4-lap-place.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "three/webgpu";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { AERO_QUEUE_FLAG, HudFrame, INPUT_FLAG, InputCommand, InputCommandView, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES, SimSharedBufferView } from "../../src/lib/sim/transport/abi";
import { applySessionInput, type V4SessionInput, type WasmSessionWorld } from "../../src/lib/sim/transport/session-inputs";
import { PLAYER_LINE_ID, V4DriveController } from "../../src/lib/v4-drive-controller";
import { V4PlaySession } from "../../src/lib/v4-session-adapter";
import { DEFAULT_TRACK_FILE, getActiveTrackData, type BuiltTrackData } from "../../src/lib/track-data";
import type { V4FieldCar } from "../../src/lib/sim/v4-field-car";
import { aiTrackJson, V4FieldLink } from "../../src/lib/v4-field-link";
import type { VehicleModelId } from "@/types/f1";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

const settle = async (n = 60): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

type World = WasmSessionWorld & {
  register_car_config_json(code: number, json: string): void;
  spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void;
  init_track_evolution(lengthM: number, baseC: number): void;
  step_500hz(image: Uint8Array, steps: number): void;
};

/** The controller's surface V4PlaySession sets a car up through; with a `world`, on the real sim */
class Drive {
  calls: string[] = [];
  view = SimSharedBufferView.create(false);
  failed: string | null = null;
  backend = "wasm-st";
  sabHud = { setLapLength: () => undefined, setSessionSource: () => undefined, setTyreGrip: () => undefined };
  coordinator = { bridge: { poses: [{ valid: false }], fluxMeta: { sectorCount: 0 }, pollPoses: () => false, poseSeq: 0 }, trackFlux: null };
  refuseTrack = false;
  aiTrackAsked = false;
  /** The field's lines in the world, and the grid places whose driver went on */
  lines = new Set<number>();
  driven: number[] = [];
  /** Run as a car is spawned, before the answer (to put one caller's calls between another's) */
  spawning: ((idx: number) => Promise<void>) | null = null;
  /** Holds the next setup back until it resolves */
  setup: Promise<void> | null = null;
  private cmd = new InputCommandView(this.view.view, this.view.cmdOffset(0));
  constructor(readonly world: World | null = null) {}
  get transport() {
    return { view: this.view };
  }
  async start() {
    return { backend: "wasm-st", requested: "wasm-st" };
  }
  async loadTrack() {
    this.calls.push("track");
  }
  async initTrackEvolution(lengthM: number, baseC: number) {
    this.world?.init_track_evolution(lengthM, baseC);
  }
  async registerCarConfigJson(code: number, json: string) {
    this.world?.register_car_config_json(code, json);
  }
  async applySetup() {
    await this.setup;
  }
  async spawnCar(idx: number, code: number, p: { x: number; y: number; z: number; yawRad: number; speedMs: number }) {
    this.calls.push(`spawn${idx || ""}`);
    await this.spawning?.(idx);
    this.world?.spawn_car(idx, code, p.x, p.y, p.z, p.yawRad, p.speedMs);
  }
  async sessionInput(m: V4SessionInput) {
    return this.world ? applySessionInput(this.world, m) : true;
  }
  /** The controller's own `fieldCall` (it notes a track as it is asked for) and the player's line, over `live()`'s */
  fieldCall = V4DriveController.prototype.fieldCall;
  setPlayerLine = V4DriveController.prototype.setPlayerLine;
  private sendPlayerLine = (V4DriveController.prototype as unknown as { sendPlayerLine: () => void }).sendPlayerLine;
  /** Each line 2 the world was given (its first offset), and the line it was told the player's car is on */
  playerLines: number[] = [];
  roadLine = 0;
  /** As lc-ai's world takes them: a track forgets the field's lines, and no driver goes on a line not loaded */
  live() {
    return {
      fieldCall: async (name: string, args: readonly unknown[]) => {
        if (name === "load_ai_track_json") {
          this.calls.push("aiTrack");
          if (this.refuseTrack) throw new Error("track refused");
          (this.world as unknown as Record<string, (...a: unknown[]) => void> | null)?.[name](...args);
          this.lines.clear();
        } else if (name === "load_ai_line") {
          this.lines.add(args[0] as number);
          if (args[0] === PLAYER_LINE_ID) this.playerLines.push((args[1] as Float64Array)[1]);
        } else if (name === "set_road_line") this.roadLine = args[1] as number;
        else if (name === "enable_ai_driver") {
          if (!this.lines.has(args[1] as number)) throw new Error(`AI driver: line ${String(args[1])} is not loaded`);
          this.driven.push(args[0] as number);
        } else return { applied: false, result: null };
        return { applied: true, result: null };
      },
    };
  }
  async setDriverAids() {
    return false;
  }
  sendInput(write: (c: InputCommandView) => void): boolean {
    write(this.cmd.at(this.view.cmdOffset(this.view.nextCommandSlot())));
    this.view.commitCommand();
    return true;
  }
  tick() {
    return { posesUpdated: false, fluxUpdated: false, hudUpdated: false };
  }
  async dispose() {}
}

interface Setup {
  drive: Drive;
  play: V4PlaySession;
  car: { vehicle: VehicleModelId; position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number }; speedMs: number };
  warned: string[];
  configure(): Promise<void>;
}

async function setUp(drive: Drive, vehicle: VehicleModelId, lapTrack: (v: VehicleModelId) => string | null, extra: Partial<Parameters<typeof V4PlaySession.start>[0]> = {}): Promise<Setup> {
  const car = { vehicle, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 };
  const warned: string[] = [];
  const play = (await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: "t",
    car: () => ({ ...car, chassis: {} as never }),
    colliders: () => ({ ground: {} as never, walls: null }),
    log: { info: () => undefined, warn: (m: unknown) => void warned.push(String(m)) },
    controller: drive as unknown as V4DriveController,
    lapTrack: () => lapTrack(car.vehicle),
    ...extra,
  }))!;
  const configure = async (): Promise<void> => {
    play.frame({}, 1 / 60, 0);
    await settle();
  };
  return { drive, play, car, warned, configure };
}

// ---- 1. the page

function pageChecks(): void {
  const page = readFileSync("src/lib/drive-session.ts", "utf8");
  check("1. /play hands V4 the AI track for every car", /\n\s+lapTrack: \(\) => aiTrackJson\(track\),/.test(page));
  check("1. and the racing line of the car's class", /\n\s+playerLine: \(\) => fieldLine\(track, physics\.racingLineId \?\? "f1"\),/.test(page));
}

// ---- 2. the session

async function sessionChecks(): Promise<void> {
  const flaps = (v: VehicleModelId): string | null => (v === "lc26" || v === "lc25" ? "{}" : null);
  const s = await setUp(new Drive(), "lc26", flaps);
  await s.configure();
  check("2. a car with flaps: the AI track goes before the spawn", s.drive.calls.join() === "track,aiTrack,spawn" && s.play.ready, s.drive.calls.join());
  s.car.vehicle = "lc25";
  await s.configure();
  check("2. another such car after it: not sent again", s.drive.calls.filter((c) => c === "aiTrack").length === 1, s.drive.calls.join());

  const road = await setUp(new Drive(), "amg-gt3", flaps);
  await road.configure();
  check("2. a car without: no AI track", road.drive.calls.join() === "track,spawn", road.drive.calls.join());
  road.car.vehicle = "lc26";
  await road.configure();
  check("2. a change to a car with flaps sends it then", road.drive.calls.filter((c) => c === "aiTrack").length === 1, road.drive.calls.join());

  const drive = new Drive();
  drive.refuseTrack = true;
  const refused = await setUp(drive, "lc26", flaps);
  await refused.configure();
  check("2. a sim that refuses the track: the car is spawned all the same, and it is told", refused.play.ready && drive.calls.includes("spawn") && refused.warned.some((m) => m.includes("AI track")), `${drive.calls.join()} ${refused.warned.join("|")}`);
  const none = await setUp(new Drive(), "lc26", () => {
    throw new Error("no samples");
  });
  await none.configure();
  check("2. a track that can't be built: the car is spawned all the same", none.play.ready, none.drive.calls.join());
}

// ---- 3. the flaps on the real sim

async function realChecks(): Promise<void> {
  const glue = "public/wasm/st/lc-sim-st.js";
  if (!existsSync(glue) || !existsSync(DEFAULT_TRACK_FILE)) {
    console.log(`  SKIP  3. the flaps on the real sim: needs ${glue} (scripts/build-wasm.sh) and ${DEFAULT_TRACK_FILE} (npm run fetch-dev-content)`);
    return;
  }
  const g = (await import(pathToFileURL(path.resolve(glue)).href)) as { initSync(i: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
  g.initSync({ module: readFileSync("public/wasm/st/lc-sim-st_bg.wasm") });
  const track: BuiltTrackData = getActiveTrackData(1200);
  const L = track.totalLengthM;
  const at = (s: number) => track.getSampleAtDistance(((s % L) + L) % L);
  for (const vehicle of ["lc26", "lc25"] as const) {
    const ts = createVehicleSim(vehicle, track, null);
    ts.setOvertakingRules?.(vehicle === "lc26" ? "straight-mode-2026" : "drs-rear");
    const circuit = ts.v4CircuitRules!();
    const zones = circuit.drsZones;
    const span = (z: (typeof zones)[number]) => (z.end - z.start + 1) % 1;
    const zone = zones.reduce((a, b) => (span(b) > span(a) ? b : a));
    // Before the detection point: DRS is earned there
    const from = (vehicle === "lc25" ? zone.detection : zone.start) * L - 30;
    const drive = new Drive(new g.WasmSimWorld());
    const s = await setUp(drive, vehicle, () => aiTrackJson(track), {
      trackLine: () => track,
      session: {
        state: (out) => (ts.v4SessionState!(out), true),
        damageLevel: () => "off",
        circuit: () => circuit,
        airDensity27: () => null,
      },
    });
    // Down the centre line at 70 % of the speed the lap has there, looking 50 m ahead: a hairpin lies between the
    // detection point and the zone, and flat out from 55 m/s the car ran wide of RISE 0.5's into the barrier
    const pace = (s: number): number => {
      let kmh = Infinity;
      for (let d = 0; d <= 50; d += 5) kmh = Math.min(kmh, at(s + d).optimalSpeedKmh);
      return (0.7 * kmh) / 3.6;
    };
    const p = at(from);
    const yaw = Math.atan2(p.tangent.x, p.tangent.z);
    Object.assign(s.car, { position: { x: p.position.x, y: 0, z: p.position.z }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: Math.min(55, pace(from)) });
    await s.configure();

    const image = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(image.buffer);
    let here = from;
    let opened = false;
    let pressedAt = -100;
    let q = 0;
    let last = { x: p.position.x, z: p.position.z };
    for (let k = 0; k < 600 && !opened; k++) {
      // Steered along the centre line
      let steer = 0;
      let throttle = 1;
      let brake = 0;
      if (k > 0) {
        const x = dv.getFloat64(SAB_POSES_OFFSET, true);
        const z = dv.getFloat64(SAB_POSES_OFFSET + 16, true);
        const [qx, qy, qz, qw] = [0, 1, 2, 3].map((i) => dv.getFloat64(SAB_POSES_OFFSET + 24 + 8 * i, true));
        for (let d = 0, best = Infinity, near = here; d <= 20; d++) {
          const c = at(near + d).position;
          const dd = (c.x - x) ** 2 + (c.z - z) ** 2;
          if (dd < best) [best, here] = [dd, near + d];
        }
        const ahead = at(here + 30).position;
        const off = Math.atan2(ahead.x - x, ahead.z - z) - Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
        steer = Math.max(-1, Math.min(1, -2.4 * Math.atan2(Math.sin(off), Math.cos(off))));
        const over = Math.hypot(x - last.x, z - last.z) / 0.05 - pace(here);
        last = { x, z };
        throttle = over < 0 ? 1 : 0;
        brake = over > 2 ? 0.6 : 0;
      }
      const press = (q & AERO_QUEUE_FLAG.AVAILABLE) !== 0 && k - pressedAt > 20;
      if (press) pressedAt = k;
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, k + 1, true);
      dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 0.05, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, throttle, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.brake.offset, brake, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.steer.offset, steer, true);
      if (press) dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.flags.offset, INPUT_FLAG.TOGGLE_AERO, true);
      drive.world!.step_500hz(image, 25);
      q = dv.getUint32(SAB_HUD_OFFSET + HudFrame.f.drs_or_aero_queue.offset, true);
      opened = (q & AERO_QUEUE_FLAG.OPEN) !== 0;
    }
    check(`3. ${vehicle}: the session's world opens the flaps in ${zone.id}`, opened, `flags ${q}, ${Math.round(here - from)} m driven`);
  }
}

// ---- 4. a field placed while the player's car changes

async function fieldChecks(): Promise<void> {
  const track = { id: "t", totalLengthM: 1000, pitLane: null, getSampleAtDistance: (s: number) => ({ position: { x: 0, y: 0, z: s }, binormal: { x: 1, y: 0, z: 0 }, width: 12, bankingRad: 0 }) } as unknown as BuiltTrackData;
  const drive = new Drive();
  const s = await setUp(drive, "mx5-cup", (v) => (v === "lc26" ? aiTrackJson(track) : null));
  await s.configure();
  // The change to the LC26: the session is at its setup while the new field sends its track, lines and cars
  let setupDone = (): void => undefined;
  drive.setup = new Promise<void>((r) => (setupDone = r));
  s.car.vehicle = "lc26";
  s.play.frame({}, 1 / 60, 0);
  drive.spawning = async (idx) => {
    if (idx === 1) {
      setupDone();
      await settle();
    }
  };
  const link = new V4FieldLink(() => s.play, track, { info: () => undefined, warn: () => undefined });
  const car = { vehicleId: "lc26", racingLineId: "f1", worldQuaternion: { x: 0, y: 0, z: 0, w: 1 }, worldPosition: { x: 0, y: 0, z: 10 }, vxMs: 0 } as unknown as V4FieldCar;
  for (const slot of [1, 2, 3]) link.place(slot, car);
  await settle(200);
  check("4. a car changed while a field goes in: every AI car gets its driver", drive.driven.join() === "1,2,3", `driven ${drive.driven.join()}; ${drive.calls.join()}`);
  check("4. the world has one track, the field's, so the new car has its place on the lap", drive.calls.filter((c) => c === "aiTrack").length === 1, drive.calls.join());
}

// ---- 5. the racing line of the player's car

async function lineChecks(): Promise<void> {
  const track = { id: "t", totalLengthM: 1000, pitLane: null, getSampleAtDistance: (s: number) => ({ position: { x: 0, y: 0, z: s }, binormal: { x: 1, y: 0, z: 0 }, width: 12, bankingRad: 0 }) } as unknown as BuiltTrackData;
  const drive = new Drive();
  let made = 0;
  const offset = { "mx5-cup": 1, "lc26": 2 } as Record<string, number>;
  let vehicle: VehicleModelId = "mx5-cup";
  const s = await setUp(drive, vehicle, () => aiTrackJson(track), { playerLine: () => (made++, new Float64Array([0, offset[vehicle], 500, offset[vehicle]])) });
  drive.spawning = async () => check("5. the line is there before the car is spawned", drive.lines.has(PLAYER_LINE_ID) && drive.roadLine === PLAYER_LINE_ID, `lines ${[...drive.lines]}, road line ${drive.roadLine}`);
  await s.configure();
  drive.spawning = null;
  check("5. a car alone: its line, once", drive.playerLines.join() === "1" && made === 1, `${drive.playerLines} (made ${made})`);
  const link = new V4FieldLink(() => s.play, track, { info: () => undefined, warn: () => undefined });
  link.place(1, { vehicleId: "mx5-cup", racingLineId: "gt3", worldQuaternion: { x: 0, y: 0, z: 0, w: 1 }, worldPosition: { x: 0, y: 0, z: 10 }, vxMs: 0 } as unknown as V4FieldCar);
  await settle(200);
  check("5. a field's track forgets it: sent again after it, beside the field's", drive.playerLines.join() === "1,1" && drive.lines.has(1) && drive.lines.has(PLAYER_LINE_ID) && drive.driven.join() === "1", `${drive.playerLines}; lines ${[...drive.lines]}; driven ${drive.driven}`);
  vehicle = s.car.vehicle = "lc26";
  await s.configure();
  check("5. another car: its own line", drive.playerLines.at(-1) === 2 && made === 2, `${drive.playerLines} (made ${made})`);
}

async function main(): Promise<void> {
  pageChecks();
  await sessionChecks();
  await realChecks();
  await fieldChecks();
  await lineChecks();
  console.log(failures === 0 ? "\nV4 lap place: all checks passed" : `\nV4 lap place: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
