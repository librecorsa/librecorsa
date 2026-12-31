/**
 * Everything /play hands V4, written down for every car, circuit and kind of session: the car's config, the circuit, the
 * session as the page tells it, the spawn's pose and speed. Taking the TypeScript physics out must not change any of it.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 node --import tsx scripts/physics/v4-page-sends.ts record <dir> [--tracks=a,b] [--cars=x,y]
 *   node --import tsx scripts/physics/v4-page-sends.ts compare <reference dir> <dir> [--examples=3]
 *
 * The page's own session adapter (`V4PlaySession`) and field link (`V4FieldLink`) run, on a V4 that only writes down
 * what it is asked; the car is made and placed by the calls drive-session.ts makes. No sim runs, so what V4 would
 * answer (its poses, its mass) is not here, and nothing sent from the middle of a lap is: each car is only put down.
 * The output holds the circuits' data: keep it out of the repository.
 *
 * Needs each circuit's `public/tracks/<id>` (data and model); a circuit without them is named and left out. To record a
 * revision that does not have this script, run a copy of it in that revision's checkout.
 *
 * Neither passes on nothing: a recording with a failed case or no case at all, and a comparison with a difference, a
 * failed case or nothing to compare, exit 1.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { V4DriveController } from "../../src/lib/v4-drive-controller";

type Send = [string, unknown];

const [mode, ...rest] = process.argv.slice(2);
const args = rest.filter((a) => !a.startsWith("--"));
const option = (name: string) => rest.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

// ---- What was sent, as plain data

/** Long strings are kept once, by their hash */
const blobs = new Map<string, string>();
const hashOf = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 20);
const kept = (s: string) => {
  if (s.length < 300) return s;
  const h = hashOf(s);
  blobs.set(h, s);
  return `@${h}`;
};
function plain(v: unknown): unknown {
  if (typeof v === "string") return kept(v);
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : Number.isFinite(v) ? v : String(v);
  if (v === null || typeof v !== "object") return v ?? null;
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) {
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    const list = ArrayBuffer.isView(v) && !(v instanceof DataView) ? (v as unknown as ArrayLike<number> & { length: number }) : null;
    return list && list.length <= 64 ? Array.from(list, plain) : `${v.constructor.name}[${bytes.byteLength} bytes]#${hashOf(bytes)}`;
  }
  if (Array.isArray(v)) return v.map(plain);
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain((v as Record<string, unknown>)[k])]));
}

// ---- Compare

function compare(refDir: string, newDir: string): void {
  const examples = Number(option("examples") ?? 3);
  const read = (dir: string) => {
    const records = new Map<string, Send[] | string>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl.gz")).sort()) {
      for (const line of gunzipSync(readFileSync(path.join(dir, file))).toString("utf8").split("\n")) {
        if (!line) continue;
        const r = JSON.parse(line) as { track: string; car: string; kind: string; sends?: Send[]; error?: string };
        records.set(`${r.track} | ${r.car} | ${r.kind}`, r.sends ?? `error: ${r.error}`);
      }
    }
    return records;
  };
  const blob = (dir: string, ref: string) => {
    const text = readFileSync(path.join(dir, "blobs", ref.slice(1)), "utf8");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  };
  /** The first paths at which `a` and `b` differ, into `out` */
  const differ = (a: unknown, b: unknown, at: string, out: { at: string; a: unknown; b: unknown }[]) => {
    if (out.length >= 12 || a === b) return;
    if (typeof a === "string" && typeof b === "string" && a.startsWith("@") && b.startsWith("@")) return differ(blob(refDir, a), blob(newDir, b), at, out);
    if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) differ((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`, out);
      return;
    }
    out.push({ at, a, b });
  };
  const ref = read(refDir);
  const now = read(newDir);
  const failed = [...ref.values(), ...now.values()].filter((v) => typeof v === "string").length;
  const groups = new Map<string, { count: number; examples: string[] }>();
  const perKind = new Map<string, [number, number]>();
  let same = 0;
  for (const key of new Set([...ref.keys(), ...now.keys()])) {
    const kind = key.split(" | ")[2];
    const tally = perKind.get(kind) ?? [0, 0];
    perKind.set(kind, tally);
    tally[1]++;
    const a = ref.get(key);
    const b = now.get(key);
    if (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b)) {
      same++;
      continue;
    }
    tally[0]++;
    const out: { at: string; a: unknown; b: unknown }[] = [];
    // (sends by their place and name)
    const named = (s: Send[] | string | undefined) => (Array.isArray(s) ? Object.fromEntries(s.map(([name, v], i) => [`${i}:${name}`, v])) : s);
    differ(named(a), named(b), "", out);
    const signature = `${kind}: ${[...new Set(out.map((d) => d.at.replace(/\.\d+:/, ".").replace(/\.\d+(?=\.|$)/g, ".#")))].slice(0, 6).join(" ")}`;
    const group = groups.get(signature) ?? { count: 0, examples: [] };
    groups.set(signature, group);
    group.count++;
    if (group.examples.length < examples) {
      group.examples.push(`${key}: ${out.slice(0, 4).map((d) => `${d.at} ${JSON.stringify(d.a)?.slice(0, 60)} -> ${JSON.stringify(d.b)?.slice(0, 60)}`).join("; ")}`);
    }
  }
  console.log(`${ref.size} records in the reference, ${now.size} in the other; ${same} the same`);
  if (failed) console.log(`${failed} record(s) are failed cases`);
  console.log("by kind (differing of all):", [...perKind].map(([k, [d, n]]) => `${k} ${d}/${n}`).join(", "));
  for (const [signature, g] of [...groups].sort((x, y) => y[1].count - x[1].count)) {
    console.log(`\n${g.count} × ${signature}`);
    for (const e of g.examples) console.log(`    ${e}`);
  }
  process.exit(ref.size > 0 && same === ref.size && same === now.size && !failed ? 0 : 1);
}

// ---- Record

async function record(outDir: string): Promise<void> {
  const trackData = await import("../../src/lib/track-data");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { CARS, carById, carOvertakingRules } = await import("../../src/lib/cars/car-registry");
  const { carPhysics } = await import("../../src/lib/cars/f1-mod-physics");
  const { createVehicleSim } = await import("../../src/lib/cars/vehicle-models");
  const { VEHICLE_CODES } = await import("../../src/lib/sim/transport/vehicle-codes");
  const { V4PlaySession } = await import("../../src/lib/v4-session-adapter");
  const aids = await import("../../src/lib/v4-aids-serializer");
  const { aiTrackJson, V4FieldLink } = await import("../../src/lib/v4-field-link");
  const { V4AiField } = await import("../../src/lib/sim/v4-ai-field");
  const { V4FieldCar, V4FieldPlayerCar } = await import("../../src/lib/sim/v4-field-car");
  const { aiDriversFor } = await import("../../src/lib/sim/ai-opponents");
  const { TrackEnvironment } = await import("../../src/lib/sim/track-environment");
  const { DEFAULT_SESSION_CONDITIONS, solarIrradianceWm2, sunElevationDeg } = await import("../../src/lib/sim/weather");
  const { DEFAULT_PLAYER_SETTINGS } = await import("../../src/lib/settings/player-settings");
  const { DEFAULT_CHASSIS_SETUP } = await import("../../src/lib/sim/car-setup");
  const { clampChassisToCarSheet } = await import("../../src/lib/sim/setup-sheet");
  const { restsInNeutral } = await import("../../src/lib/sim/neutral-spawn");
  const { InputCommandView, SimSharedBufferView } = await import("../../src/lib/sim/transport/abi");
  // How the page moves its own car in a V4 drive: it follows V4's where this revision has that, else it steps it
  const sessionCar = await import("../../src/lib/v4-session-car").catch(() => null);
  type Car = ReturnType<typeof createVehicleSim>;
  type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];
  type Built = ReturnType<typeof trackData.getActiveTrackData>;

  /** A V4 that writes down what it is asked */
  class Recorder {
    log: Send[] = [];
    view = SimSharedBufferView.create(false);
    failed: string | null = null;
    backend = "wasm-st";
    gridCap = null;
    aiTrackAsked = false;
    sabHud = { setLapLength() {}, setSessionSource() {}, setTyreGrip() {}, setBrakeSlip() {}, getSnapshot: () => ({ fuelKg: 0 }), raw: { damageBody: new Float32Array(4), damageSuspension: new Float32Array(4), damageOverall: 0, damageFlags: 0 } };
    coordinator = { bridge: { poses: [], fluxMeta: { sectorCount: 0 }, pollPoses: () => false, poseSeq: 0 }, trackFlux: null };
    private cmd = new InputCommandView(this.view.view, this.view.cmdOffset(0));
    private say(name: string, value: unknown) {
      this.log.push([name, plain(value)]);
    }
    get transport() {
      return { view: this.view, backend: this.backend };
    }
    async start() {
      return { backend: "wasm-st", requested: "wasm-st" };
    }
    async loadTrack(t: unknown) {
      this.say("loadTrack", t);
    }
    async initTrackEvolution(lengthM: number, baseC: number) {
      this.say("initTrackEvolution", [lengthM, baseC]);
    }
    async registerCarConfigJson(code: number, json: string) {
      this.say("registerCarConfigJson", [code, json]);
    }
    async applySetup(...a: unknown[]) {
      this.say("applySetup", a);
    }
    async spawnCar(idx: number, code: number, pose: unknown) {
      this.say("spawnCar", [idx, code, pose]);
    }
    async v4Coverage() {
      return null;
    }
    async sessionInput(input: unknown) {
      this.say("sessionInput", input);
      return true;
    }
    async fieldCall(name: string, a: unknown) {
      if (name === "load_ai_track_json") this.aiTrackAsked = true;
      this.say(`fieldCall ${name}`, a);
      // (the calls that read something back have no sim to read it from)
      return { applied: name !== "tyre_radii_m", result: name === "settle_ahead" ? 0 : null };
    }
    async setDriverAids(idx: number, json: string) {
      this.say("setDriverAids", [idx, json]);
      return true;
    }
    sendInput(write: (c: InstanceType<typeof InputCommandView>) => void) {
      write(this.cmd.at(this.view.cmdOffset(this.view.nextCommandSlot())));
      this.view.commitCommand();
      return true;
    }
    tick() {
      return { posesUpdated: false, fluxUpdated: false, hudUpdated: false };
    }
    async dispose() {}
  }

  const pause = async (n = 40) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  };
  const settings = DEFAULT_PLAYER_SETTINGS;
  const quiet = { info() {}, warn() {} };

  /** The session's car, as drive-session.ts `createCar` makes it for a new player */
  const makeCar = (carId: (typeof CARS)[number]["id"], track: Built, root: ReturnType<typeof loadTrackGeometry>): Car => {
    const def = carById(carId);
    const vehicle = carPhysics(carId);
    const car = createVehicleSim(vehicle, track, root, def.bodyPlan, undefined);
    car.useV4Brakes?.(aids.v4BrakeFrontShare(vehicle));
    const rules = carOvertakingRules(def);
    if (rules !== undefined) car.setOvertakingRules?.(rules);
    car.aiAutopilot = false;
    car.assistPreset = settings.assistPreset;
    car.gamepadAssistEnabled = settings.gamepadAssist;
    car.autoGearbox = settings.autoGearbox;
    car.autoOvertake = settings.autoOvertake;
    car.autoClutch = settings.autoClutch;
    car.restInNeutral = restsInNeutral(settings);
    car.aeroPreset = "balanced";
    car.tireCompound = car.v4StartCompound ?? car.tyreCompounds?.[0] ?? "soft";
    car.resetToStartGrid(false);
    car.setTyreSetup(car.getTyreSetup());
    car.applyChassisSetup?.(clampChassisToCarSheet(vehicle, DEFAULT_CHASSIS_SETUP));
    return car;
  };

  interface Ctx {
    car: Car;
    carId: (typeof CARS)[number]["id"];
    track: Built;
    env: InstanceType<typeof TrackEnvironment>;
    colliders: { ground: unknown; walls: unknown };
  }

  /** The page's V4 session on `ctx`'s car (drive-session.ts, where it starts V4PlaySession) */
  const open = async (ctx: Ctx, drive: Recorder, race: { timeTrial: boolean; damage: "off" | "reduced" }) => {
    const { car, track, env } = ctx;
    const vehicle = carPhysics(ctx.carId);
    const mode = aids.v4SetupMode(race.timeTrial, false, false);
    const chassis = aids.effectiveChassisSetup(mode, clampChassisToCarSheet(vehicle, DEFAULT_CHASSIS_SETUP));
    const v4Car = { vehicle, chassis, position: car.worldPosition, quaternion: car.worldQuaternion, speedMs: 0 };
    const play = await V4PlaySession.start({
      search: "?sim=wasm-st",
      trackId: track.id,
      car: () => {
        v4Car.position = car.worldPosition;
        v4Car.quaternion = car.worldQuaternion;
        v4Car.speedMs = car.telemetry.speedMs;
        return v4Car;
      },
      colliders: () => ctx.colliders as never,
      baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
      trackLine: () => track,
      lapTrack: () => (car.overtakingRules === undefined ? null : aiTrackJson(track)),
      session: {
        state: (out) => {
          if (!car.v4SessionState) return false;
          car.v4SessionState(out);
          const w = env.weather;
          out.trackTempC = w.trackTempC;
          out.hasSky = true;
          out.solarWm2 = solarIrradianceWm2(sunElevationDeg(w.clockH), w.cloudCover);
          out.cloud = w.cloudCover;
          out.humidity = w.humidityPct / 100;
          out.airC = w.ambientC;
          out.surfacePreset = w.conditions.surfacePreset ?? "natural";
          out.surfaceTimeScale = w.conditions.surfaceTimeScale ?? 1;
          out.fullGripHeld = env.trackEvolution.fullGrip;
          out.roadRestarts = env.weatherRestarts;
          return true;
        },
        damageLevel: () => race.damage,
        circuit: () => car.v4CircuitRules?.() ?? null,
        airDensity27: () => car.v4AirDensity27 ?? null,
      },
      log: quiet,
      controller: drive as unknown as V4DriveController,
    });
    if (!play) throw new Error("V4 did not start");
    return play;
  };
  type Play = Awaited<ReturnType<typeof open>>;

  let nowMs = 0;
  const frames = async (play: Play, n: number) => {
    for (let i = 0; i < n; i++) {
      play.frame({}, 1 / 60, (nowMs += 1000));
      await pause();
    }
  };
  /** The frames until the car is in V4, then the driver's aids and dials as the page sends them */
  const spawnAndAids = async (play: Play, ctx: Ctx) => {
    const { car } = ctx;
    for (let i = 0; i < 100 && !play.ready; i++) await frames(play, 1);
    await frames(play, 2);
    const st = car.getLiveTunerState?.();
    if (st) {
      play.setLiveControls(aids.serializeLiveControlsJson(st, false));
      play.setDriverAids(
        aids.serializeDriverAidsJson(carPhysics(ctx.carId), { keyboardTuning: settings.keyboardTuning, padTuning: settings.padTuning, gamepadAssist: car.gamepadAssistEnabled, assistPreset: car.assistPreset }, st, car.autoGearbox, true, null)
      );
    }
    await pause();
  };

  /** One placement of the car in a session of its own */
  const solo = async (ctx: Ctx, place: (car: Car) => void, timeTrial = false): Promise<Send[]> => {
    const drive = new Recorder();
    const play = await open(ctx, drive, { timeTrial, damage: "off" });
    ctx.car.setEnergySession?.(timeTrial);
    place(ctx.car);
    ctx.env.update(1 / 60, [ctx.car]);
    await spawnAndAids(play, ctx);
    await play.dispose();
    return drive.log;
  };

  /** Five seconds of the car driven on: what its next placement starts from */
  const driveOn = (ctx: Ctx) => {
    const { car } = ctx;
    const at = car.worldPosition.clone();
    const quat = car.worldQuaternion.clone();
    const yaw = Math.atan2(2 * (quat.w * quat.y + quat.x * quat.z), 1 - 2 * (quat.y * quat.y + quat.x * quat.x));
    const hubs = car.wheels.map(() => at.y + 0.3) as [number, number, number, number];
    for (let i = 1; i <= 300; i++) {
      if (sessionCar) {
        const d = i * 0.5;
        sessionCar.advanceSessionCar(
          car,
          () => ({
            pos: [at.x + Math.sin(yaw) * d, at.y, at.z + Math.cos(yaw) * d], quat: [quat.x, quat.y, quat.z, quat.w], vel: [Math.sin(yaw) * 30, 0, Math.cos(yaw) * 30], yawRate: 0, steerAngle: 0, speedKmh: 108,
            rpm: 7000, throttle: 0.6, brake: 0, gear: 3, wheelSpinRad: [i, i, i, i], wheelHubY: hubs,
          }),
          1 / 60,
          {}
        );
      } else {
        car.step(1 / 60, { throttle: 0.6 });
      }
    }
  };

  /** An AI race of two rivals: started, and, with `again`, driven and started once more (only that start is written) */
  const race = async (ctx: Ctx, standing: boolean, again: boolean): Promise<Send[]> => {
    const drive = new Recorder();
    const { car, track, env } = ctx;
    const play = await open(ctx, drive, { timeTrial: false, damage: "reduced" });
    const link = new V4FieldLink(() => play, track);
    const base = ((car as { twin?: Car }).twin ?? car) as unknown as Physics;
    const drivers = aiDriversFor(2);
    const cars = drivers.map((_, i) => V4FieldCar.of(base, i + 1, link));
    // (a revision that does not take the last argument leaves it)
    const ofPlayer = V4FieldPlayerCar.ofPlayer as (...a: unknown[]) => InstanceType<typeof V4FieldPlayerCar>;
    const player = ofPlayer(base, link, car, () => play.respawn(), (base as unknown as { vehicle: unknown }).vehicle);
    const field = new V4AiField(link, track, player, drivers, env, cars, 85, quiet, 11);
    field.gridOrder = "pace";
    field.playerGrid = "back";
    field.raceLaps = 5;
    field.damageLevel = "reduced";
    await spawnAndAids(play, ctx);
    const start = async () => {
      field.startRace(standing);
      play.respawn();
      for (let i = 0; i < 12; i++) {
        field.update(1 / 60);
        await frames(play, 1);
      }
    };
    await start();
    if (again) {
      driveOn(ctx);
      drive.log = [];
      await start();
    }
    field.dispose?.();
    await play.dispose();
    return drive.log;
  };

  const wet = { ...DEFAULT_SESSION_CONDITIONS, weather: "heavy_rain" as const };
  const kinds: [string, (ctx: Ctx) => Promise<Send[]>][] = [
    ["practice", (c) => solo(c, (car) => car.resetToStartGrid(true, 0, undefined, false, false))],
    ["qualifying", (c) => solo(c, (car) => car.resetToStartGrid(true, 0, undefined, false, true))],
    ["time-trial", (c) => solo(c, (car) => car.resetToStartGrid(true, 0, undefined, false, false), true)],
    ["standstill", (c) => solo(c, (car) => car.resetToStartGrid(false))],
    ["grid-slot-7", (c) => solo(c, (car) => car.resetToStartGrid(false, 7))],
    ["rolling-slot-3", (c) => solo(c, (car) => car.resetToStartGrid(true, 3, 10, true))],
    ["turn-2", (c) => solo(c, (car) => car.teleportToTurn?.(2))],
    ["tow-mid-lap", (c) => solo(c, (car) => car.teleportToDistance(c.track.totalLengthM * 0.4, 0))],
    ["practice-again", async (c) => {
      driveOn(c);
      return solo(c, (car) => car.resetToStartGrid(true, 0, undefined, false, false));
    }],
    ["ai-standing", (c) => race({ ...c, car: makeCar(c.carId, c.track, rootNow) }, true, false)],
    ["ai-rolling", (c) => race({ ...c, car: makeCar(c.carId, c.track, rootNow) }, false, false)],
    ["ai-standing-again", (c) => race({ ...c, car: makeCar(c.carId, c.track, rootNow) }, true, true)],
  ];
  let rootNow: ReturnType<typeof loadTrackGeometry>;

  mkdirSync(path.join(outDir, "blobs"), { recursive: true });
  const trackIds = option("tracks")?.split(",") ?? (JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string }[]).map((t) => t.id);
  const carIds = (option("cars")?.split(",") as typeof CARS[number]["id"][] | undefined) ?? CARS.filter((c) => !c.mod && carPhysics(c.id) in VEHICLE_CODES).map((c) => c.id);
  const skipped: string[] = [];
  let records = 0;
  let failed = 0;
  const t0 = Date.now();
  for (const trackId of trackIds) {
    const file = path.join("public/tracks", trackId, "track_data.json");
    let root: ReturnType<typeof loadTrackGeometry>;
    let track: Built;
    try {
      if (!existsSync(file)) throw new Error("no track data");
      trackData.setActiveTrack(trackId, JSON.parse(readFileSync(file, "utf8")));
      track = trackData.getActiveTrackData(1200);
      root = loadTrackGeometry(track);
    } catch (err) {
      skipped.push(`${trackId} (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
      continue;
    }
    rootNow = root;
    const found = trackColliders(root);
    const colliders = { ground: found.ground?.toBuffers() ?? null, walls: found.walls.toBuffers() };
    const lines: string[] = [];
    let errors = 0;
    for (const carId of carIds) {
      let car: Car | null = null;
      for (const [kind, run] of kinds) {
        const head = { track: trackId, car: carId, kind };
        try {
          const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
          car ??= makeCar(carId, track, root);
          lines.push(JSON.stringify({ ...head, sends: await run({ car, carId, track, env, colliders }) }));
          if (kind === "practice") {
            const rainEnv = new TrackEnvironment(track, wet);
            lines.push(JSON.stringify({ ...head, kind: "practice-wet", sends: await solo({ car, carId, track, env: rainEnv, colliders }, (c) => c.resetToStartGrid(true, 0, undefined, false, false)) }));
          }
        } catch (err) {
          errors++;
          lines.push(JSON.stringify({ ...head, error: err instanceof Error ? err.message.split("\n")[0] : String(err) }));
        }
      }
    }
    records += lines.length;
    failed += errors;
    writeFileSync(path.join(outDir, `${trackId}.jsonl.gz`), gzipSync(lines.join("\n") + "\n"));
    for (const [h, text] of blobs) {
      const at = path.join(outDir, "blobs", h);
      if (!existsSync(at)) writeFileSync(at, text);
    }
    blobs.clear();
    console.log(`${trackId}: ${lines.length} records, ${errors} errors, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  if (skipped.length) console.log(`left out: ${skipped.join(", ")}`);
  if (failed || !records) throw new Error(`${records} records, ${failed} of them failed`);
}

if (mode === "compare" && args.length === 2) compare(args[0], args[1]);
else if (mode === "record" && args.length === 1) {
  record(args[0]).then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    }
  );
} else {
  console.log("usage: v4-page-sends.ts record <dir> [--tracks=a,b] [--cars=x,y] | compare <reference> <dir>");
  process.exit(2);
}
