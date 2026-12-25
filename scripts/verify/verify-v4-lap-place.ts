/**
 * A session with no field still gives V4 a place on the lap for a car whose rules go by it (v4-session-adapter.ts
 * `lapTrack`). V4 knows where a car is on the lap from its AI track alone: without it no DRS or Straight Mode zone ever
 * opens and a lap's energy is never reset.
 *
 *  1. The page hands the AI track in for a car with flaps only, and every car with a per-lap energy limit has flaps
 *  2. V4PlaySession sends it once, before the spawn; not for a car without; a sim that refuses it still spawns the car
 *  3. On the real st build and RISE Motordrome (skipped where either is missing): the world the session set up opens the
 *     LC26's Straight Mode and the LC25's DRS in a zone
 *  4. A car changed to one with flaps while a field is placed: the session sends no second track, which would forget the
 *     field's lines, so every AI car gets its driver
 *
 *   npx tsx scripts/verify/verify-v4-lap-place.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "three/webgpu";
import { CARS, carOvertakingRules } from "../../src/lib/cars/car-registry";
import { carPhysics } from "../../src/lib/cars/f1-mod-physics";
import { createVehicleSim, VEHICLE_MODELS } from "../../src/lib/cars/vehicle-models";
import { AERO_QUEUE_FLAG, HudFrame, INPUT_FLAG, InputCommand, InputCommandView, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES, SimSharedBufferView } from "../../src/lib/sim/transport/abi";
import { applySessionInput, type V4SessionInput, type WasmSessionWorld } from "../../src/lib/sim/transport/session-inputs";
import { V4DriveController } from "../../src/lib/v4-drive-controller";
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
  /** The controller's own `fieldCall` (it notes a track as it is asked for), over `live()`'s */
  fieldCall = V4DriveController.prototype.fieldCall;
  /** As lc-ai's world takes them: a track forgets the field's lines, and no driver goes on a line not loaded */
  live() {
    return {
      fieldCall: async (name: string, args: readonly unknown[]) => {
        if (name === "load_ai_track_json") {
          this.calls.push("aiTrack");
          if (this.refuseTrack) throw new Error("track refused");
          (this.world as unknown as Record<string, (...a: unknown[]) => void> | null)?.[name](...args);
          this.lines.clear();
        } else if (name === "load_ai_line") this.lines.add(args[0] as number);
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
  check("1. /play hands V4 the AI track for a car with flaps, and for no other", /lapTrack: \(\) => \(physics\.overtakingRules === undefined \? null : aiTrackJson\(track\)\),/.test(page));
  const limited = CARS.filter((c) => {
    const ers = VEHICLE_MODELS[carPhysics(c.id)].simProfile?.config.ers;
    return [ers?.deployPerLapJ, ers?.harvestPerLapJ].some((j) => j !== undefined && j > 0 && Number.isFinite(j));
  });
  const without = limited.filter((c) => (carOvertakingRules(c) ?? "none") === "none");
  check("1. every car with a per-lap energy limit has flaps, so it gets the AI track", limited.length > 0 && without.length === 0, `limited ${limited.map((c) => c.id)}; without flaps ${without.map((c) => c.id)}`);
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
    const p = at(from);
    const yaw = Math.atan2(p.tangent.x, p.tangent.z);
    Object.assign(s.car, { position: { x: p.position.x, y: 0, z: p.position.z }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: 55 });
    await s.configure();

    const image = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(image.buffer);
    let here = from;
    let opened = false;
    let pressedAt = -100;
    let q = 0;
    for (let k = 0; k < 160 && !opened; k++) {
      // Steered along the centre line
      let steer = 0;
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
      }
      const press = (q & AERO_QUEUE_FLAG.AVAILABLE) !== 0 && k - pressedAt > 20;
      if (press) pressedAt = k;
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, k + 1, true);
      dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 0.05, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, 1, true);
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

async function main(): Promise<void> {
  pageChecks();
  await sessionChecks();
  await realChecks();
  await fieldChecks();
  console.log(failures === 0 ? "\nV4 lap place: all checks passed" : `\nV4 lap place: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
