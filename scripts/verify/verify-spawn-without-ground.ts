/**
 * A car put down where a wheel has nothing under it, or a step (beside the road, at an edge of the collider):
 *
 *  1. Its place stays a number and it stands as high as on whole ground, on holes of several shapes round one wheel.
 *  2. With no ground at all it stays where it was asked to be.
 *  3. A place that is not a number is never sent to V4, for the player's car or one of the field's: the car goes to the
 *     road instead, and the console is told once.
 *
 * A made-up straight road and ground, no hosted files and no WASM. Run: node scripts/verify/run-verify.mjs spawn-without-ground
 */
import { createVehicleSim } from "@/lib/cars/vehicle-models";
import type { ChassisSetup } from "@/lib/sim/car-setup";
import type { GroundHit, GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { SimSharedBufferView } from "@/lib/sim/transport/abi";
import type { SpawnPose } from "@/lib/sim/transport/v4-transport";
import { DEFAULT_SURFACE_TABLE } from "@/lib/sim/track-surfaces";
import type { V4FieldCar } from "@/lib/sim/v4-field-car";
import type { BuiltTrackData } from "@/lib/track-data";
import type { V4DriveController } from "@/lib/v4-drive-controller";
import { V4FieldLink, type V4FieldSession } from "@/lib/v4-field-link";
import { V4PlaySession } from "@/lib/v4-session-adapter";
import type { VehicleModelId } from "@/types/f1";
import { createFlatTestTrack } from "../lib/flat-track";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  ${detail}` : ""}`);
}

/** The road's height: well off zero, so a car put down at zero shows */
const H = 12;
/** One grid slot, off the middle of a straight road 20 m wide */
const grid = { slot: 0, s: 100, lateral: 3, position: [-3, H, 100] as [number, number, number], yawRad: 0, forward: [0, 0, 1] as [number, number, number] };
const track: BuiltTrackData = { ...createFlatTestTrack(2000, 20, 400), spawnGrid: [grid] };
const [X, , Z] = grid.position;
const YAW = grid.yawRad;
const FX = Math.sin(YAW);
const FZ = Math.cos(YAW);

/** Flat at `H`; `under` says how far below that the ground is at a point of the car's own frame (null: none) */
function ground(smooth: boolean, under: (along: number, left: number) => number | null): GroundQuery {
  return {
    smooth,
    stateless: false,
    query: (px: number, pz: number, probeY: number, out: GroundHit) => {
      const drop = under((px - X) * FX + (pz - Z) * FZ, (px - X) * FZ - (pz - Z) * FX);
      if (drop === null || H - drop > probeY) return false;
      out.height = H - drop;
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
      out.surface = "road";
      out.grip = DEFAULT_SURFACE_TABLE.road.friction;
      out.props = DEFAULT_SURFACE_TABLE.road;
      return true;
    },
  };
}

function holeChecks(id: VehicleModelId): void {
  const car = createVehicleSim(id, track, null);
  const v = car as unknown as { vehicle: { ground: GroundQuery; cgToFrontM: number; cgToRearM: number; config: { chassis: { trackWidthFront: number; trackWidthRear: number } } } };
  const stand = (speedMs: number) => {
    car.restorePose!({ x: X, z: Z, yawRad: YAW, speedMs });
    const p = car.worldPosition;
    const q = car.worldQuaternion;
    return { p, numbers: Number.isFinite(p.x + p.y + p.z + q.x + q.y + q.z + q.w) };
  };
  v.vehicle.ground = ground(false, () => 0);
  const whole = stand(0).p.y;
  const { cgToFrontM: a, cgToRearM: b, config } = v.vehicle;
  const wheels = [
    ["rear left", -b, 0.5 * config.chassis.trackWidthRear],
    ["front left", a, 0.5 * config.chassis.trackWidthFront],
  ] as const;
  const bad: string[] = [];
  let tried = 0;
  for (const [wheel, along, left] of wheels) {
    for (const smooth of [false, true]) {
      for (const r of [0.1, 0.3, 0.6, 1.2]) {
        for (const off of [-0.2, -0.05, 0, 0.05, 0.2]) {
          for (const shape of ["disc", "edge", "lip"] as const) {
            const holed = (x: number, y: number) => (shape === "disc" ? Math.hypot(x - along, y - left - off) < r : y > left + off && (along < 0 ? x < along + r : x > along - r));
            v.vehicle.ground = ground(smooth, (x, y) => (!holed(x, y) ? 0 : shape === "lip" ? 3 * r : null));
            const at = stand(0);
            tried++;
            if (!at.numbers || Math.abs(at.p.y - whole) > 0.5) bad.push(`${wheel} ${smooth ? "smooth " : ""}${shape} r${r} off${off}: y ${at.p.y.toFixed(2)}`);
          }
        }
      }
    }
  }
  check(`1. ${id}: a hole or a step under one wheel (${tried} shapes) leaves the car standing on the road`, bad.length === 0, `${bad.length}: ${bad.slice(0, 4).join("; ")}`);

  v.vehicle.ground = ground(false, () => 0);
  stand(0);
  v.vehicle.ground = ground(false, () => null);
  for (const speedMs of [0, 20]) {
    const at = stand(speedMs);
    check(
      `2. ${id}: no ground at all (${speedMs} m/s): it stays where it was asked to be`,
      at.numbers && Math.hypot(at.p.x - X, at.p.z - Z) < 0.05 && Math.abs(at.p.y - whole) < 0.1,
      `${at.p.x - X} ${at.p.y - whole} ${at.p.z - Z}`
    );
  }
}

const settle = async (n = 60): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The page's controller, down to what the two ways into V4 ask of it */
class Recorder {
  failed: string | null = null;
  disposed = false;
  backend = "wasm-st";
  readonly spawned: (SpawnPose & { slot: number })[] = [];
  readonly moved: number[][] = [];
  readonly view = SimSharedBufferView.create(false);
  readonly sabHud = { setLapLength: () => undefined, setSessionSource: () => undefined, setTyreGrip: () => undefined, setLapClock: () => undefined };
  readonly coordinator = { bridge: { poses: [], fluxMeta: { sectorCount: 0 }, pollPoses: () => false, poseSeq: 0 }, trackFlux: null };
  get transport() {
    return { view: this.view, writeFieldCommand: () => undefined };
  }
  async start() {
    return { backend: "wasm-st", requested: "wasm-st" };
  }
  async loadTrack() {}
  async initTrackEvolution() {}
  async applySetup() {}
  async registerCarConfigJson() {}
  async spawnCar(slot: number, _code: number, pose: SpawnPose) {
    this.spawned.push({ ...pose, slot });
  }
  async setDriverAids() {
    return true;
  }
  async sessionInput() {
    return true;
  }
  async fieldCall(name: string, args: number[] = []) {
    if (name === "place_car") this.moved.push(args.slice(1));
    return { applied: true, result: name === "car_limits_json" ? "{}" : name === "tyre_radii_m" ? new Float64Array([0.34, 0.35]) : null };
  }
  sendInput() {
    return true;
  }
  tick() {
    return { posesUpdated: false, fluxUpdated: false, hudUpdated: false, nowMs: 0 };
  }
  async dispose() {}
}

/** Whether a place sent to V4 is all numbers and on the road */
function onRoad(p: SpawnPose | undefined): boolean {
  if (!p || !Number.isFinite(p.x + p.y + p.z + p.yawRad + p.speedMs)) return false;
  const at = track.projectWorldToTrack(p.x, p.z);
  return Math.abs(at.lateralOffset) < 0.5 * at.sample.width;
}

async function doorChecks(): Promise<void> {
  const warned: string[] = [];
  const log = { info: () => undefined, warn: (...a: unknown[]) => void (String(a[0]).includes("not a number") && warned.push(String(a[0]))) };
  const drive = new Recorder();
  const car = { vehicle: "amg-gt3" as const, chassis: {} as ChassisSetup, position: { x: Number.NaN, y: Number.NaN, z: Number.NaN }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 };
  const session = (await V4PlaySession.start({
    search: "?sim=wasm-st",
    car: () => car,
    colliders: () => ({ ground: {}, walls: null }) as unknown as ReturnType<Parameters<typeof V4PlaySession.start>[0]["colliders"]>,
    road: () => track,
    log,
    controller: drive as unknown as V4DriveController,
  }))!;
  const frames = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      session.frame({}, 1 / 60, 0);
      await settle();
    }
  };
  await frames();
  check("3. the player's car spawned from a place that is not a number goes on the road", onRoad(drive.spawned[0]), JSON.stringify(drive.spawned[0]));
  session.moveCar({ x: Number.NaN, y: 0, z: Number.NaN, yawRad: 0, speedMs: 0 });
  await settle();
  const [x, y, z, yawRad, speedMs] = drive.moved[0] ?? [];
  check("3. ... and one moved there", onRoad({ x, y, z, yawRad, speedMs }), JSON.stringify(drive.moved));
  const there = { x: X + 1, y: grid.position[1], z: Z, yawRad: YAW, speedMs: 3 };
  session.moveCar(there);
  await settle();
  check("3. ... a place that is all numbers goes as it is", drive.moved[1]?.join() === [there.x, there.y, there.z, there.yawRad, there.speedMs].join(), JSON.stringify(drive.moved[1]));
  check("3. ... and the console was told once", warned.length === 1, `${warned.length}`);
  await session.dispose();

  warned.length = 0;
  const rec = new Recorder();
  const link = new V4FieldLink(() => ({ controller: rec as unknown as V4DriveController, ready: true, polledLeadS: () => 0, carPoseLive: true }) as unknown as V4FieldSession, track, log as unknown as Console);
  for (const slot of [1, 2]) {
    const ai = createVehicleSim("amg-gt3", track, null);
    Object.defineProperties(ai, {
      placedOn: { value: null },
      worldPosition: { value: { x: Number.NaN, y: Number.NaN, z: Number.NaN } },
    });
    link.place(slot, ai as unknown as V4FieldCar);
    await settle(200);
  }
  check("3. the field's cars too", rec.spawned.length === 2 && rec.spawned.every(onRoad), JSON.stringify(rec.spawned));
  check("3. ... and the console was told once", warned.length === 1, `${warned.length}`);
}

async function main(): Promise<void> {
  for (const id of ["lc26", "porsche-911-rsr", "mx5-cup", "ka100"] as VehicleModelId[]) holeChecks(id);
  await doorChecks();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} spawn-without-ground checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
