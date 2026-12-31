/**
 * The mass the page's g's and braking guide allow for is the one V4 runs, not the car's config's: V4 lays a measured
 * car's own mass over it (`chassis_mass_kg`, crates/lc-ai/src/v4_calibration.rs) and says so in its coverage.
 *
 *   node scripts/verify/run-verify.mjs v4-car-mass      (needs public/wasm/st, bash scripts/build-wasm.sh)
 *
 *  1. every car on the real sim, standing: its wheels carry the mass the coverage says, else the config's, with its fuel
 *  2. every car through /play's adapter: `guideMassKg` is that mass with V4's fuel, and a car change takes the new one
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createSabHudSnapshot } from "../../src/components/hud/sab-hud-source";
import type { V4DriveController } from "../../src/lib/v4-drive-controller";
import { v4AppliedMassKg, v4CarConfig, V4PlaySession } from "../../src/lib/v4-session-adapter";
import { serializeCarConfigEnvelopeJson } from "../../src/lib/v4-aids-serializer";
import { isBuiltinVehicleCode, VEHICLE_CODES, vehicleCodeOf } from "../../src/lib/sim/transport/vehicle-codes";
import { HudFrame, InputCommand, InputCommandView, POSE_FLAG, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_TOTAL_BYTES, SimSharedBufferView, SimSharedHeader } from "../../src/lib/sim/transport/abi";
import type { CarTelemetry, VehicleModelId } from "@/types/f1";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(78)} ${detail}`);
};

interface World {
  register_car_config_json(code: number, json: string): void;
  spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void;
  step_500hz(image: Uint8Array, steps: number): void;
  v4_coverage_json(car: number): string;
}

const JS = path.join(process.cwd(), "public/wasm/st/lc-sim-st.js");
const WASM = path.join(process.cwd(), "public/wasm/st/lc-sim-st_bg.wasm");
const G = 9.81;
const FUEL_KG = 40;
const cars = Object.keys(VEHICLE_CODES) as VehicleModelId[];

/** A new world with `vehicle` standing at grid place 0 */
function worldWith(make: () => World, vehicle: VehicleModelId): World {
  const world = make();
  const code = vehicleCodeOf(vehicle);
  if (!isBuiltinVehicleCode(code)) world.register_car_config_json(code, serializeCarConfigEnvelopeJson(vehicle));
  world.spawn_car(0, code, 0, 0, 0, 0, 0);
  return world;
}

/** The car held on the brakes for two seconds: what its wheels carry (N) and its fuel (kg), over the last half second */
function standing(world: World): { loadN: number; fuelKg: number } {
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const loads = SAB_HUD_OFFSET + HudFrame.f.normal_load_n.offset;
  let loadN = 0, fuelKg = 0, read = 0;
  for (let k = 0; k < 40; k++) {
    image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, k + 1, true);
    dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 25 * 0.002, true);
    dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.brake.offset, 1, true);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
    dv.setUint32(SimSharedHeader.f.ffb_write_idx.offset, 0, true);
    world.step_500hz(image, 25);
    if (k < 30) continue;
    for (let w = 0; w < 4; w++) loadN += dv.getFloat32(loads + 4 * w, true);
    fuelKg += dv.getFloat32(SAB_HUD_OFFSET + HudFrame.f.fuel_kg.offset, true);
    read++;
  }
  return { loadN: loadN / read, fuelKg: fuelKg / read };
}

/** The controller's surface the adapter sets a car up and draws it through, on a world of the real sim */
class Drive {
  view = SimSharedBufferView.create(false);
  failed: string | null = null;
  backend = "wasm-st";
  world: World | null = null;
  /** A sim that does not answer the coverage */
  noReadout = false;
  sabHud = { setLapLength: () => undefined, setSessionSource: () => undefined, setTyreGrip: () => undefined, setBrakeSlip: () => undefined, getSnapshot: () => ({ fuelKg: FUEL_KG }) };
  private pose = {
    valid: true,
    flags: POSE_FLAG.PLAYER,
    pos: new Float64Array(3),
    quat: new Float64Array([0, 0, 0, 1]),
    vel: new Float32Array(3),
    yawRate: 0,
    steerAngle: 0,
    speedKmh: 0,
    rpm: 4000,
    throttle: 0,
    brake: 0,
    gear: 0,
    activeAeroMode: 0,
    wheelSpinRad: new Float32Array(4),
    wheelHubY: new Float32Array(4),
    brakeDiscTempC: new Float32Array(4),
  };
  coordinator = { bridge: { poses: [this.pose], fluxMeta: { sectorCount: 0 }, pollPoses: () => true, poseSeq: 0 }, trackFlux: null };
  private cmd = new InputCommandView(this.view.view, this.view.cmdOffset(0));
  constructor(private readonly make: () => World) {
    this.world = make();
  }
  get transport() {
    return { view: this.view };
  }
  async start() {
    return { backend: "wasm-st", requested: "wasm-st" };
  }
  async loadTrack() {}
  async initTrackEvolution() {}
  async registerCarConfigJson(code: number, json: string) {
    this.world!.register_car_config_json(code, json);
  }
  async applySetup() {}
  async spawnCar(idx: number, code: number, p: { x: number; y: number; z: number; yawRad: number; speedMs: number }) {
    this.world!.spawn_car(idx, code, p.x, p.y, p.z, p.yawRad, p.speedMs);
  }
  async v4Coverage(idx: number) {
    if (this.noReadout) throw new Error("no readout");
    return JSON.parse(this.world!.v4_coverage_json(idx)) as Record<string, unknown>;
  }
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
    write(this.cmd.at(this.view.cmdOffset(this.view.nextCommandSlot())));
    this.view.commitCommand();
    return true;
  }
  tick() {
    return { posesUpdated: false, fluxUpdated: false, hudUpdated: false };
  }
  async dispose() {}
}

const settle = async (n = 60): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

async function playWith(drive: Drive, first: VehicleModelId) {
  const car = { vehicle: first, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 };
  const play = (await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: "t",
    car: () => ({ ...car, chassis: {} as never }),
    colliders: () => ({ ground: {} as never, walls: null }),
    log: { info: () => undefined, warn: () => undefined },
    controller: drive as unknown as V4DriveController,
  }))!;
  const base = { telemetry: createSabHudSnapshot() as unknown as CarTelemetry, maxSteerAngleRad: 0.4 };
  const pos = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }); } };
  const quat = { x: 0, y: 0, z: 0, w: 1, set(x: number, y: number, z: number, w: number) { Object.assign(this, { x, y, z, w }); } };
  /** `vehicle` set up and drawn until the sim has said its mass: the mass its telemetry carries */
  const guideMass = async (vehicle: VehicleModelId): Promise<number | undefined> => {
    car.vehicle = vehicle;
    play.frame({}, 1 / 60, 0);
    await settle();
    drive.view.publish("pose", drive.view.backSlot("pose"));
    for (let frame = 0; frame < 2; frame++) {
      if (!play.drawnPose(pos as never, quat as never)) return undefined;
      play.drawnVisuals(pos as never, quat as never, base as never, null, 1 / 60);
      await settle();
    }
    return (play.drawnTelemetry() as CarTelemetry | null)?.guideMassKg;
  };
  return { play, guideMass };
}

async function main(): Promise<void> {
  // Every check here weighs a car on the real sim
  if (!existsSync(JS) || !existsSync(WASM)) {
    console.log("  SKIP  1. and 2. the cars' masses on the real sim: needs public/wasm/st (bash scripts/build-wasm.sh)");
    return;
  }
  const glue = (await import(pathToFileURL(JS).href)) as { initSync(init: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
  glue.initSync({ module: readFileSync(WASM) });
  const make = () => new glue.WasmSimWorld();

  console.log("== 1. What the wheels carry, standing");
  const run = new Map<VehicleModelId, number>();
  const laid: VehicleModelId[] = [];
  for (const vehicle of cars) {
    const world = worldWith(make, vehicle);
    const config = v4CarConfig(vehicle)!.chassis.totalMassKg;
    const applied = v4AppliedMassKg(JSON.parse(world.v4_coverage_json(0)) as Record<string, unknown>);
    const dry = applied ?? config;
    run.set(vehicle, dry);
    const { loadN, fuelKg } = standing(world);
    const weighed = loadN / G;
    const off = (kg: number) => Math.abs(weighed - kg) / weighed;
    check(`${vehicle}: the reported mass is what stands on its wheels`, off(dry + fuelKg) < 0.005, `${weighed.toFixed(1)} kg against ${dry} + ${fuelKg.toFixed(1)}`);
    if (Math.abs(dry - config) > 0.01 * config) {
      laid.push(vehicle);
      check(`${vehicle}: …and the config's ${config} kg is not`, off(config + fuelKg) > 0.005, `${(100 * off(config + fuelKg)).toFixed(1)} % out`);
    }
  }
  check("V4 lays its own mass over some cars (else this suite proves nothing)", laid.length > 0, laid.join(", "));

  console.log("\n== 2. What the page's telemetry carries");
  for (const vehicle of cars) {
    const drive = new Drive(make);
    const { play, guideMass } = await playWith(drive, vehicle);
    const got = await guideMass(vehicle);
    const want = run.get(vehicle)! + FUEL_KG;
    check(`${vehicle}: guideMassKg is V4's mass with its fuel`, got !== undefined && Math.abs(got - want) < 1e-6, `${got} of ${want}`);
    await play.dispose();
  }

  const heavy = laid[0];
  const plain = cars.find((c) => !laid.includes(c))!;
  if (heavy) {
    const drive = new Drive(make);
    const { play, guideMass } = await playWith(drive, heavy);
    await guideMass(heavy);
    const then = await guideMass(plain);
    check(`a change from ${heavy} to ${plain}: the new car's mass`, then !== undefined && Math.abs(then - (run.get(plain)! + FUEL_KG)) < 1e-6, `${then}`);
    const back = await guideMass(heavy);
    check("…and back again", back !== undefined && Math.abs(back - (run.get(heavy)! + FUEL_KG)) < 1e-6, `${back}`);
    await play.dispose();

    const old = new Drive(make);
    old.noReadout = true;
    const without = await playWith(old, heavy);
    const kg = await without.guideMass(heavy);
    const config = v4CarConfig(heavy)!.chassis.totalMassKg + FUEL_KG;
    check("a sim without the readout: the config's mass, as before", kg !== undefined && Math.abs(kg - config) < 1e-6, `${kg}`);
    await without.play.dispose();
  }
}

main().then(
  () => {
    console.log(failures === 0 ? (existsSync(WASM) ? "\nThe page weighs each car as V4 does." : "\nNothing checked: no st build.") : `\n${failures} check(s) failed`);
    process.exit(failures === 0 ? 0 : 1);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
