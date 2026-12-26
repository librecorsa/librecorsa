/**
 * A mod car with a physics file of its own drives on that file in V4, and never on its base model's (issue #695):
 *
 *  1. Every base model, with one mod car on it: its envelope is the mod's config, static toe and fuel, and names no car
 *     (V4 would put that car's measured figures over the file); the base's own envelope is what it was.
 *  2. The page hands it over: the player's car (V4PlaySession) and the cars of the field (V4FieldLink) are registered
 *     from their own envelopes and spawned by their own codes, the base beside them by its own.
 *  3. The driver aids are the mod's, and physics V4 refuses are told to the page by either way in.
 *  4. On the real sim, from what the page registered: a heavier, a lighter, a slow-turbo and an electric mod each go as their
 *     files say, and a car of the game's own goes bit for bit as it does with no mod about.
 *
 * Made-up cars only. Part 4 needs public/wasm/st (bash scripts/build-wasm.sh) and is skipped without it.
 *
 * Run: npm run verify v4-mod-car
 */
import { existsSync } from "node:fs";
import { ownWheelLockDeg } from "@/lib/cars/own-wheel-lock";
import { createVehicleSim, VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { MOD_PHYSICS_FORMAT, modSimProfile } from "@/lib/mods/mod-physics";
import { DEFAULT_PLAYER_SETTINGS } from "@/lib/settings/player-settings";
import type { ChassisSetup } from "@/lib/sim/car-setup";
import type { CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";
import { SimSharedBufferView } from "@/lib/sim/transport/abi";
import { isModVehicleCode, modVehicleCodeOf, VEHICLE_CODES, vehicleCodeOf } from "@/lib/sim/transport/vehicle-codes";
import type { V4FieldCar } from "@/lib/sim/v4-field-car";
import { getActiveTrackData } from "@/lib/track-data";
import { serializeCarConfigEnvelopeJson, serializeDriverAidsJson, v4BrakeFrontShare, type DriverAidsJson } from "@/lib/v4-aids-serializer";
import type { V4DriveController } from "@/lib/v4-drive-controller";
import { V4FieldLink, type V4FieldSession } from "@/lib/v4-field-link";
import { V4PlaySession } from "@/lib/v4-session-adapter";
import type { VehicleModelId } from "@/types/f1";
import { loadGlueFiles, V4Car } from "../physics/lib/v4-headless";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${ok || !detail ? "" : `: ${detail}`}`);
}
const none = (name: string, bad: readonly string[]) => check(name, bad.length === 0, bad.slice(0, 5).join("; "));

const vehicles = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
const baseOf = (v: VehicleModelId): CarSimProfile => VEHICLE_MODELS[v].simProfile!;
function mod(base: VehicleModelId, name: string, profile: unknown): CarSimProfile {
  const r = modSimProfile(baseOf(base), { format: MOD_PHYSICS_FORMAT, profile }, `mod:tester.made-up/${name}@1`);
  if (!r.ok) throw new Error(`${name} on ${base}: ${r.errors.join("; ")}`);
  return r.profile;
}
const massOf = (v: VehicleModelId): number => baseOf(v).config.chassis.totalMassKg;

// ---- 1. the envelope, on every base

interface Envelope {
  config: { chassis: { totalMassKg: number }; brakes: { front_bias: number } };
  garage: Record<string, unknown>;
  fuel?: { fuelFlowKgS?: number };
  carId?: string;
}
const envelopeOf = (v: VehicleModelId, own?: CarSimProfile): Envelope => JSON.parse(serializeCarConfigEnvelopeJson(v, own)) as Envelope;
const modded = vehicles.filter((v) => VEHICLE_MODELS[v].simProfile);
const before = new Map(modded.map((v) => [v, serializeCarConfigEnvelopeJson(v)]));
const onEach = new Map(
  modded.map((v) => {
    const { fuelLPerS1000Rpm: _, ...rest } = { fuelLPerS1000Rpm: 0, config: { chassis: { totalMassKg: massOf(v) + 123 }, brakes: { front_bias: 0.515 } } };
    return [v, mod(v, `on-${v}`, baseOf(v).fuelLPerS1000Rpm === undefined ? { ...rest, fuelFlowKgS: 0.0123 } : { ...rest, fuelLPerS1000Rpm: 0.0123 })];
  })
);
check(`every model can be a mod's base (${modded.length})`, modded.length === vehicles.length);
none("its envelope has the mod's config", modded.filter((v) => { const e = envelopeOf(v, onEach.get(v)); return e.config.chassis.totalMassKg !== massOf(v) + 123 || e.config.brakes.front_bias !== 0.515; }));
none("... its fuel", modded.filter((v) => !JSON.stringify(envelopeOf(v, onEach.get(v)).fuel).includes("0.0123")));
none("... and names no car, or V4 would put the base's measured figures over it", modded.filter((v) => envelopeOf(v, onEach.get(v)).carId !== undefined));
none("the base's own is what it was", modded.filter((v) => serializeCarConfigEnvelopeJson(v) !== before.get(v) || envelopeOf(v).config.chassis.totalMassKg !== massOf(v)));
const codes = modded.map((v) => modVehicleCodeOf(onEach.get(v)!));
check("each has a code of its own, apart from every model's", new Set(codes).size === codes.length && codes.every(isModVehicleCode) && Object.values(VEHICLE_CODES).every((c) => !isModVehicleCode(c)));
check("... which it keeps", modded.every((v, i) => modVehicleCodeOf(onEach.get(v)!) === codes[i]));

// ---- 2. the page's way in

const heavy = mod("amg-gt3", "heavy", { config: { chassis: { totalMassKg: massOf("amg-gt3") * 1.6 } }, steerRatio: 9.5 });
const light = mod("amg-gt3", "light", { config: { chassis: { totalMassKg: massOf("amg-gt3") * 0.7 } } });
/** Its base with nothing changed, and with a turbo that takes twenty times as long to fill (the power curve is the filled engine's) */
const plain = mod("porsche-934-rsr", "plain", { turbo: true });
const lazy = mod("porsche-934-rsr", "slow-turbo", { config: { engine: { turbo: { spoolUpS: baseOf("porsche-934-rsr").config.engine.turbo!.spoolUpS * 20 } } } });
/** One gear, a motor and no engine, half its base's power */
const electric = mod("amg-gt3", "electric", {
  config: {
    gearbox: { ratios: [2.2], finalDrive: 4, gears: { redline_rpm: 15800, upshift_rpm: 15700, downshift_rpm: 1000, brake_downshift_rpm: 1000 } },
    engine: { powerCurve: [[0, 0], [6000, 150], [15000, 150], [16000, 0]] },
    ers: { torqueLut: [[0, 240], [6000, 240], [15000, 95], [16000, 0]], ERS_MAX_DEPLOY: 150_000, ERS_MAX_CHARGE: 2.5e8 },
    electricDrive: { modes: [{ name: "Drive", crank: [{ input: "throttle", combine: "add", lut: [[0, 0], [1, 1]], min: 0, max: 1 }] }], defaultMode: 0, electricOnly: true },
  },
});

/** The page's controller, down to what the two ways in ask of it: what it is told, kept for the real sim */
class Recorder {
  failed: string | null = null;
  disposed = false;
  backend = "wasm-st";
  readonly registered = new Map<number, string>();
  readonly spawned = new Map<number, number>();
  readonly aids = new Map<number, string>();
  readonly view = SimSharedBufferView.create(false);
  readonly sabHud = { setLapLength: () => undefined, setSessionSource: () => undefined, setTyreGrip: () => undefined, setLapClock: () => undefined };
  readonly coordinator = { bridge: { poses: [], fluxMeta: { sectorCount: 0 }, pollPoses: () => false, poseSeq: 0 }, trackFlux: null };
  /** Registrations the sim refuses */
  refuses: (code: number) => boolean = () => false;
  get transport() {
    return { view: this.view, writeFieldCommand: () => undefined };
  }
  async start() {
    return { backend: "wasm-st", requested: "wasm-st" };
  }
  async loadTrack() {}
  async initTrackEvolution() {}
  async applySetup() {}
  async registerCarConfigJson(code: number, json: string) {
    if (this.refuses(code)) throw new Error("a made-up refusal");
    this.registered.set(code, json);
  }
  async spawnCar(slot: number, code: number) {
    this.spawned.set(slot, code);
  }
  async setDriverAids(slot: number, json: string) {
    this.aids.set(slot, json);
    return true;
  }
  async sessionInput() {
    return true;
  }
  async fieldCall(name: string) {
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
const settle = async (n = 60): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const quiet = { info: () => undefined, warn: () => undefined };

/** The player's car on `own` made on `vehicle`, as the page starts V4 with it */
async function playerOn(vehicle: VehicleModelId, own: CarSimProfile | null, refuses: (code: number) => boolean = () => false) {
  const drive = new Recorder();
  drive.refuses = refuses;
  const told: string[] = [];
  const car = { vehicle, own, chassis: {} as ChassisSetup, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 };
  const session = await V4PlaySession.start({
    search: "?sim=wasm-st",
    car: () => car,
    colliders: () => ({ ground: {}, walls: null }) as unknown as ReturnType<Parameters<typeof V4PlaySession.start>[0]["colliders"]>,
    onOwnRefused: (o) => void told.push(o.id),
    log: quiet,
    controller: drive as unknown as V4DriveController,
  });
  const frame = async (): Promise<void> => {
    session?.frame({}, 1 / 60, 0);
    await settle();
  };
  await frame();
  await frame();
  return { drive, session, car, told, frame };
}

async function pageChecks(): Promise<Map<number, string>> {
  const all = new Map<number, string>();
  const keep = (d: Recorder) => d.registered.forEach((json, code) => all.set(code, json));
  const bad: string[] = [];
  for (const [vehicle, own] of [["amg-gt3", heavy], ["amg-gt3", light], ["porsche-934-rsr", lazy], ["porsche-934-rsr", plain], ["amg-gt3", electric], ["lc26", onEach.get("lc26")!]] as const) {
    const { drive, session } = await playerOn(vehicle, own);
    const code = drive.spawned.get(0);
    if (code !== modVehicleCodeOf(own) || drive.registered.get(code) !== serializeCarConfigEnvelopeJson(vehicle, own)) bad.push(`${own.id} went in as ${code}`);
    keep(drive);
    await session?.dispose();
  }
  none("the player's mod car goes into V4 on its own physics, whatever its base", bad);

  const { drive, session, car, frame } = await playerOn("amg-gt3", heavy);
  const swaps: (number | undefined)[] = [];
  for (const own of [light, null, heavy]) {
    car.own = own;
    await frame();
    swaps.push(drive.spawned.get(0));
  }
  check("switched between two mods of one base and the base: each its own", swaps.join() === [modVehicleCodeOf(light), VEHICLE_CODES["amg-gt3"], modVehicleCodeOf(heavy)].join(), swaps.join());
  await session?.dispose();

  // The field: the page's own cars of the field, as they are made
  const track = getActiveTrackData(1200);
  const rec = new Recorder();
  const link = new V4FieldLink(() => ({ controller: rec as unknown as V4DriveController, ready: true, polledLeadS: () => 0, carPoseLive: true }) as unknown as V4FieldSession, track, quiet as unknown as Console);
  const seats: [VehicleModelId, CarSimProfile | null][] = [["amg-gt3", heavy], ["amg-gt3", light], ["amg-gt3", null], ["porsche-934-rsr", lazy], ["porsche-934-rsr", null]];
  seats.forEach(([v, own], i) => link.place(i + 1, createVehicleSim(v, track, null, undefined, own ?? undefined) as unknown as V4FieldCar));
  await settle(200);
  const went = seats.map((_, i) => rec.spawned.get(i + 1));
  const want = seats.map(([v, own]) => (own ? modVehicleCodeOf(own) : vehicleCodeOf(v)));
  check("the field's mod cars go in on their own physics, the base beside them on its own", went.join() === want.join(), `${went.join()} for ${want.join()}`);
  none("... from their own envelopes", seats.filter(([v, own]) => own && rec.registered.get(modVehicleCodeOf(own)) !== serializeCarConfigEnvelopeJson(v, own)).map(([, own]) => own!.id));
  keep(rec);
  link.dispose();

  // ---- 3. the aids, and a refusal

  const levels = { tcLevel: 3, tc2Level: 3, tcSlipAngleLevel: 0, absLevel: 3 };
  const aids = (own: CarSimProfile | null) => JSON.parse(serializeDriverAidsJson("amg-gt3", { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "pro" }, levels, true, false, null, own)) as DriverAidsJson;
  check("the driver aids are the mod's", JSON.stringify(aids(heavy)) !== JSON.stringify(aids(null)) && JSON.stringify(aids(heavy)).includes('"steer_ratio":9.5'));
  const base = aids(null);
  check("... and where its file has none, the base's", JSON.stringify(aids(electric)) === JSON.stringify({ ...base, car: { ...base.car, pad_rear_limit: true } }));
  check("a pad's stick held into a turn is limited by its rear tyres, whatever its base's is", aids(heavy).car.pad_rear_limit && !base.car.pad_rear_limit);
  check("its steering wheel turns as far as its lock and ratio say, an unchanged one's as its base's", ownWheelLockDeg(heavy) === 2 * heavy.config.chassis.maxRoadWheelDeg * 9.5 && ownWheelLockDeg(light) === null);
  check("its brakes split as its file has them", v4BrakeFrontShare("lc26", onEach.get("lc26")) === 0.515 && v4BrakeFrontShare("lc26") !== 0.515);

  const no = await playerOn("amg-gt3", heavy, isModVehicleCode);
  check("physics V4 refuses: the player's car goes on its base's, and the page is told", no.drive.spawned.get(0) === VEHICLE_CODES["amg-gt3"] && no.told.join() === heavy.id && no.session?.failed === null, `${no.drive.spawned.get(0)} ${no.told.join()}`);
  const other = new V4FieldLink(() => ({ controller: no.drive as unknown as V4DriveController, ready: true, polledLeadS: () => 0, carPoseLive: true }) as unknown as V4FieldSession, track, quiet as unknown as Console);
  other.place(1, createVehicleSim("amg-gt3", track, null, undefined, light) as unknown as V4FieldCar);
  other.place(2, createVehicleSim("amg-gt3", track, null, undefined, heavy) as unknown as V4FieldCar);
  await settle(200);
  check("... one of the field's too, and each once", no.drive.spawned.get(1) === VEHICLE_CODES["amg-gt3"] && no.told.join() === [heavy.id, light.id].join(), no.told.join());
  other.dispose();
  await no.session?.dispose();
  return all;
}

// ---- 4. the real sim

async function simChecks(registered: ReadonlyMap<number, string>): Promise<void> {
  if (!existsSync(loadGlueFiles.js) || !existsSync(loadGlueFiles.wasm)) {
    console.log("SKIP  the real sim: needs public/wasm/st (bash scripts/build-wasm.sh)");
    return;
  }
  /** The car of `code` flat out from 90 km/h for `s` seconds on a flat plane (no wheelspin: its engine and mass), in a sim with everything the page registered */
  const run = async (code: number, withMods = true, s = 6) => {
    const car = await V4Car.create("amg-gt3", null, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 25 }, { registered: { code, configs: withMods ? registered : new Map() } });
    let kmh = 0;
    for (let t = 0; t < s; t += 0.016) kmh = car.step(8, { throttle: 1, brake: 0, steer: 0 }).speedKmh;
    const state = car.digest();
    car.free();
    return { kmh, state };
  };
  const amg = await run(VEHICLE_CODES["amg-gt3"]);
  const [h, l, e, slow] = [await run(modVehicleCodeOf(heavy)), await run(modVehicleCodeOf(light)), await run(modVehicleCodeOf(electric)), await run(modVehicleCodeOf(lazy))];
  console.log(`      6 s flat out from 90 km/h: the base ${amg.kmh.toFixed(1)} km/h, 1.6 x its mass ${h.kmh.toFixed(1)}, 0.7 x ${l.kmh.toFixed(1)}, half-power electric ${e.kmh.toFixed(1)}`);
  check("a mod 1.6 times its base's mass pulls away slower on the real sim, one of 0.7 quicker", h.kmh < amg.kmh - 15 && l.kmh > amg.kmh + 8, `${h.kmh} ${amg.kmh} ${l.kmh}`);
  check("an electric one of half its power goes on its motor and its one gear", e.kmh > 100 && e.kmh < amg.kmh - 15, `${e.kmh} ${amg.kmh}`);
  check("the turbo car's base is registered as itself beside it", registered.get(VEHICLE_CODES["porsche-934-rsr"]) === serializeCarConfigEnvelopeJson("porsche-934-rsr"));
  const as934 = await run(modVehicleCodeOf(plain));
  check("a turbo that fills more slowly pulls away slower", slow.kmh < as934.kmh - 2, `${slow.kmh} ${as934.kmh}`);
  const alone = await run(VEHICLE_CODES["amg-gt3"], false);
  check("a car of the game's own goes bit for bit as with no mod registered", alone.state === amg.state && alone.kmh === amg.kmh);
}

void (async () => {
  await simChecks(await pageChecks());
  console.log(failures === 0 ? `\nAll ${checks} checks of mod cars on V4 passed.` : `\n${failures} of ${checks} checks failed.`);
  process.exit(failures === 0 ? 0 : 1);
})();
