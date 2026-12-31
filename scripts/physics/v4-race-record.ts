/**
 * A fixed-seed AI race on the real V4 build, headless, written down: every message the page sends the sim worker frame
 * by frame (the field's caps and line biases among them), the standings every ten seconds, each car's place at each
 * new lap, the pit stops, the contacts, the results and V4's state at the end. A change to the AI cars' stand-ins must
 * leave all of it as it was.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 node --import tsx scripts/physics/v4-race-record.ts record <dir> [--races=a,b] [--ai=9] [--seed=7]
 *   node --import tsx scripts/physics/v4-race-record.ts compare <reference dir> <dir>
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 node --import tsx scripts/physics/v4-race-record.ts check <circuit>:<car>:<laps> ... [--ai=11] [--stops=0] [--cars=class] [--lines=players]
 *
 * `check` races any pair over any distance and writes nothing down but one line of its result per race: who finished,
 * who was out or a lap down, the most worn tyre and the contacts (a pair for the longer online races, series-rotation.ts).
 * `--cars=class`: the AI's cars are a mix of the car's class (race-groups.ts), and the line says how each car did.
 * `--lines=players`: the AI has the lines out of the quickest players' laps, as the page gives it.
 *
 * The page's session (`V4PlaySession`), field link (`V4FieldLink`), field (`V4AiField`) and sim worker run; the frame
 * loop round them is this script's, in drive-session.ts's order, with the player's car on the Autopilot. The page's
 * clock and Math.random are fixed and every frame waits for the worker, so a run repeats to the bit.
 *
 * Needs the st build (scripts/build-wasm.sh; `LC_WASM_DIR` for another tree's) and each circuit's
 * `public/tracks/<id>`. The output holds the circuits' data: keep it out of the repository.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import type { CarId } from "../../src/lib/cars/car-registry";

const [mode, ...rest] = process.argv.slice(2);
const args = rest.filter((a) => !a.startsWith("--"));
const option = (name: string) => rest.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** `check`: the races named on the command line */
const checked = mode === "check" ? args.map((a) => ({ name: a, track: a.split(":")[0], car: a.split(":")[1] as CarId, weather: "clear" as const, laps: Number(a.split(":")[2]) })) : null;
const stopsRequired = checked ? Number(option("stops") ?? 0) : 1;
const classField = checked !== null && option("cars") === "class";
const playersLines = checked !== null && option("lines") === "players";

const RACES = [
  { name: "rise-dry", track: "rwanda_official_short", car: "lc26", weather: "clear", laps: 4 },
  { name: "istanbul-dry", track: "istanbul_park", car: "amg-gt3", weather: "clear", laps: 3 },
  { name: "rise-wet", track: "rwanda_official_short", car: "lc26", weather: "heavy_rain", laps: 3 },
] as const;

const FRAME_S = 1 / 60;
/** A standings row is written this often */
const STANDINGS_FRAMES = 600;
/** A race that has not closed by then is cut off here */
const MAX_FRAMES = 60 * 60 * (checked ? 70 : 20);

const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 20);

/** A message's value as plain data: long strings and binary by their hash */
function plain(v: unknown): unknown {
  if (typeof v === "string") return v.length < 120 ? v : `@${sha(v)}`;
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : Number.isFinite(v) ? v : String(v);
  if (v === null || typeof v !== "object") return v ?? null;
  if (v instanceof ArrayBuffer) return `#${sha(new Uint8Array(v))}`;
  if (ArrayBuffer.isView(v)) return `#${sha(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))}`;
  if (Array.isArray(v)) return v.map(plain);
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain((v as Record<string, unknown>)[k])]));
}

function compare(refDir: string, newDir: string): void {
  let different = 0;
  const names = readdirSync(refDir).filter((f) => f.endsWith(".jsonl.gz")).sort();
  for (const file of names) {
    const lines = (dir: string) => gunzipSync(readFileSync(path.join(dir, file))).toString("utf8").split("\n").filter(Boolean);
    const [a, b] = [lines(refDir), lines(newDir)];
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    if (at === a.length && a.length === b.length) {
      console.log(`${file}: the same, ${a.length} lines`);
      continue;
    }
    different++;
    console.log(`${file}: differs from line ${at + 1} (${a.length} and ${b.length} lines)`);
    console.log(`    ${a[at]?.slice(0, 600)}`);
    console.log(`    ${b[at]?.slice(0, 600)}`);
  }
  process.exit(names.length > 0 && different === 0 ? 0 : 1);
}

async function record(outDir: string | null): Promise<void> {
  // The page's clock and dice, fixed
  let clockMs = 1000;
  let ticks = 0;
  performance.now = () => clockMs + Math.min(++ticks, 999) * 0.001;
  let dice = 0;
  Math.random = () => {
    dice = (dice + 0x6d2b79f5) | 0;
    let t = Math.imul(dice ^ (dice >>> 15), 1 | dice);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // (three.js's WebGPU build first, as on the page)
  await import("three/webgpu");
  const trackData = await import("../../src/lib/track-data");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { carById, carOvertakingRules } = await import("../../src/lib/cars/car-registry");
  const { carPhysics } = await import("../../src/lib/cars/f1-mod-physics");
  const { createVehicleSim } = await import("../../src/lib/cars/vehicle-models");
  const { V4PlaySession } = await import("../../src/lib/v4-session-adapter");
  const aids = await import("../../src/lib/v4-aids-serializer");
  const { aiTrackJson, V4FieldLink } = await import("../../src/lib/v4-field-link");
  const { advanceSessionCar } = await import("../../src/lib/v4-session-car");
  const { V4AiField } = await import("../../src/lib/sim/v4-ai-field");
  const { V4FieldCar, V4FieldPlayerCar } = await import("../../src/lib/sim/v4-field-car");
  const { aiDriversFor } = await import("../../src/lib/sim/ai-opponents");
  const { readPlayerLines } = await import("../../src/lib/sim/player-lines");
  const { quickRaceCars } = await import("../../src/lib/sim/race-field-cars");
  const { V4SimClock } = await import("../../src/lib/sim/v4-sim-clock");
  const { V4GridHold } = await import("../../src/lib/sim/v4-grid-hold");
  const { TrackEnvironment } = await import("../../src/lib/sim/track-environment");
  const { DEFAULT_SESSION_CONDITIONS, solarIrradianceWm2, sunElevationDeg } = await import("../../src/lib/sim/weather");
  const { DEFAULT_PLAYER_SETTINGS } = await import("../../src/lib/settings/player-settings");
  const { DEFAULT_CHASSIS_SETUP } = await import("../../src/lib/sim/car-setup");
  const { clampChassisToCarSheet } = await import("../../src/lib/sim/setup-sheet");
  const { restsInNeutral } = await import("../../src/lib/sim/neutral-spawn");
  const { MT_GLUE, ST_GLUE, detectWasmCapabilities } = await import("../../src/lib/sim/transport/wasm-loader");
  const { createWasmWorkerCore } = await import("../../src/lib/sim/transport/wasm-sim-worker");
  const { FieldCommand } = await import("../../src/lib/sim/transport/abi");
  type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];
  type CoreArgs = Parameters<typeof createWasmWorkerCore>;

  // ---- the real st build behind the real worker core
  const wasmDir = path.resolve(process.env.LC_WASM_DIR ?? "public/wasm/st");
  const glue = (await import(pathToFileURL(path.join(wasmDir, "lc-sim-st.js")).href)) as Record<string, (...a: never[]) => unknown> & { WasmSimWorld: unknown };
  const bytes = readFileSync(path.join(wasmDir, "lc-sim-st_bg.wasm"));
  const sim = {
    WasmSimWorld: glue.WasmSimWorld,
    initThreadPool: glue.initThreadPool,
    abi_total_bytes: () => glue.abi_total_bytes(),
    abi_layout_fingerprint_hex: () => glue.abi_layout_fingerprint_hex(),
    hasThreads: () => glue.wasm_has_threads(),
    default: async () => (glue.initSync as unknown as (i: { module: BufferSource }) => unknown)({ module: bytes }),
  };
  const caps = detectWasmCapabilities({
    crossOriginIsolated: false,
    SharedArrayBuffer,
    Atomics,
    validate: (b: Uint8Array<ArrayBuffer>) => WebAssembly.validate(b),
    hardwareConcurrency: 8,
  });

  const settings = DEFAULT_PLAYER_SETTINGS;
  const quiet = { info() {}, warn() {} };
  const seed = Number(option("seed") ?? 7);
  const aiCount = Number(option("ai") ?? 9);
  const wanted = option("races")?.split(",");
  if (outDir) mkdirSync(outDir, { recursive: true });

  for (const race of checked ?? RACES.filter((r) => !wanted || wanted.includes(r.name))) {
    const started = Date.now();
    clockMs = 1000;
    ticks = 0;
    dice = seed;
    const file = path.join("public/tracks", race.track, "track_data.json");
    trackData.setActiveTrack(race.track, JSON.parse(readFileSync(file, "utf8")));
    const track = trackData.getActiveTrackData(1200);
    const root = loadTrackGeometry(track);
    const found = trackColliders(root);
    const colliders = { ground: found.ground?.toBuffers() ?? null, walls: found.walls.toBuffers() };
    const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: race.weather });

    /** The session's car, as drive-session.ts `createCar` makes it for a new player */
    const def = carById(race.car);
    const vehicle = carPhysics(race.car);
    const car = createVehicleSim(vehicle, track, root, def.bodyPlan, undefined);
    car.useV4Brakes?.(aids.v4BrakeFrontShare(vehicle));
    const rules = carOvertakingRules(def);
    if (rules !== undefined) car.setOvertakingRules?.(rules);
    car.assistPreset = settings.assistPreset;
    car.gamepadAssistEnabled = settings.gamepadAssist;
    car.autoGearbox = true;
    car.autoOvertake = settings.autoOvertake;
    car.autoClutch = settings.autoClutch;
    car.restInNeutral = restsInNeutral(settings);
    car.aeroPreset = "balanced";
    car.tireCompound = race.weather === "clear" ? (car.v4StartCompound ?? car.tyreCompounds?.[0] ?? "soft") : "wet";
    car.resetToStartGrid(false);
    car.setTyreSetup(car.getTyreSetup());
    const chassis = clampChassisToCarSheet(vehicle, DEFAULT_CHASSIS_SETUP);
    car.applyChassisSetup?.(chassis);

    // ---- what the page sends the worker
    const out: string[] = [];
    let frame = 0;
    let posted = 0;
    let barrier = false;
    let caps_ = createHash("sha256");
    let fieldCommands = 0;
    let cappedCommands = 0;
    const note = (what: string, value: unknown) => {
      if (outDir) out.push(JSON.stringify([frame, what, value]));
    };
    const channel = new MessageChannel();
    createWasmWorkerCore(channel.port2 as unknown as CoreArgs[0], {
      loadOptions: {
        capabilities: caps,
        threads: 1,
        importModule: async (url: string) => {
          if (url.endsWith(ST_GLUE)) return sim;
          throw new Error(`unexpected glue ${url} (${MT_GLUE} is not loaded here)`);
        },
      },
      close: () => channel.port2.close(),
    } as unknown as CoreArgs[1]);
    const worker = {
      onmessage: null as null | ((ev: { data: unknown }) => void),
      onerror: null,
      postMessage(m: Record<string, unknown>, transfer?: Transferable[]) {
        posted++;
        if (!barrier) {
          const { type, id: _id, ...body } = m as { type: string; id?: unknown; cmd?: ArrayBuffer };
          if (type === "field" && body.cmd) {
            const view = new DataView(body.cmd);
            const read = (offset: number) => Array.from({ length: 20 }, (_, i) => plain(view.getFloat32(offset + 4 * i, true)));
            const [cap, bias] = [read(FieldCommand.f.cap_ms.offset), read(FieldCommand.f.line_bias_m.offset)];
            caps_.update(JSON.stringify([cap, bias]));
            fieldCommands++;
            if (cap.some((c) => typeof c === "number")) cappedCommands++;
            note(type, [cap, bias]);
          } else note(type, plain(body));
        }
        channel.port1.postMessage(m, transfer as never);
      },
      terminate: () => channel.port1.close(),
    };
    channel.port1.on("message", (data) => worker.onmessage?.({ data }));

    let field: InstanceType<typeof V4AiField> | null = null;
    const v4Car = { vehicle, chassis: aids.effectiveChassisSetup(aids.v4SetupMode(false, false, false), chassis), position: car.worldPosition, quaternion: car.worldQuaternion, speedMs: 0 };
    const play = await V4PlaySession.start({
      search: "?sim=wasm-st",
      trackId: track.id,
      car: () => {
        v4Car.position = car.worldPosition;
        v4Car.quaternion = car.worldQuaternion;
        v4Car.speedMs = car.telemetry.speedMs;
        return v4Car;
      },
      colliders: () => colliders as never,
      baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
      trackLine: () => track,
      lapTrack: () => (car.overtakingRules === undefined ? null : aiTrackJson(track)),
      carContact: () => field?.playerCarContact,
      session: {
        state: (state) => {
          if (!car.v4SessionState) return false;
          car.v4SessionState(state);
          const w = env.weather;
          state.trackTempC = w.trackTempC;
          state.hasSky = true;
          state.solarWm2 = solarIrradianceWm2(sunElevationDeg(w.clockH), w.cloudCover);
          state.cloud = w.cloudCover;
          state.humidity = w.humidityPct / 100;
          state.airC = w.ambientC;
          state.surfacePreset = w.conditions.surfacePreset ?? "natural";
          state.surfaceTimeScale = w.conditions.surfaceTimeScale ?? 1;
          state.fullGripHeld = env.trackEvolution.fullGrip;
          state.roadRestarts = env.weatherRestarts;
          return true;
        },
        damageLevel: () => "reduced",
        circuit: () => car.v4CircuitRules?.() ?? null,
        airDensity27: () => car.v4AirDensity27 ?? null,
      },
      log: quiet,
      startOptions: {
        env: { location: "https://librecorsa.org/play", capabilities: caps },
        transportOptions: { wasm: { createWorker: () => worker as never, autoStep: true } },
      },
    });
    if (!play) throw new Error("V4 did not start");
    const transport = play.controller.transport as unknown as { v4Coverage(car: number): Promise<unknown>; stateHash(): Promise<string> };

    /** Until the worker has run all that was sent and nothing more follows from its answers */
    const drain = async () => {
      for (let round = 0; round < 50; round++) {
        const before = posted;
        // (refused before there is a car at place 0, which answers as well)
        barrier = true;
        const answered = transport.v4Coverage(0).catch(() => undefined);
        barrier = false;
        await answered;
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        if (posted === before + 1) return;
      }
      throw new Error(`frame ${frame}: the worker never went quiet`);
    };

    // ---- the race, as drive-session.ts builds and runs it
    const base = ((car as { twin?: unknown }).twin ?? car) as unknown as Physics;
    const lines = playersLines ? readPlayerLines(JSON.parse(readFileSync(path.join("public/racing-lines", `${race.track}.json`), "utf8")), track) : null;
    const models = quickRaceCars(race.car, classField ? "class" : "same", aiCount, seed);
    const link = new V4FieldLink(() => play, track, quiet, lines && Promise.resolve(lines), base as unknown as ConstructorParameters<typeof V4FieldLink>[4], models.map((id) => carPhysics(id)));
    const drivers = aiDriversFor(aiCount).map((d, i) => ({ ...d, car: models[i] }));
    const sims = new Map<CarId, Physics>([[race.car, base]]);
    for (const id of models) if (!sims.has(id)) sims.set(id, createVehicleSim(carPhysics(id), track, root, carById(id).bodyPlan) as unknown as Physics);
    const cars = drivers.map((d, i) => V4FieldCar.of(sims.get(d.car)!, i + 1, link));
    const player = V4FieldPlayerCar.ofPlayer(base, link, car, () => play.respawn(), (base as unknown as { vehicle?: object }).vehicle);
    field = new V4AiField(link, track, player, drivers, env, cars, 85, quiet, seed);
    field.gridOrder = "pace";
    field.playerGrid = "back";
    field.raceLaps = race.laps;
    field.pitStopsRequired = stopsRequired;
    field.damageLevel = "reduced";

    const clock = new V4SimClock(0.25);
    const hold = new V4GridHold();
    const tick = async (run: () => void) => {
      frame++;
      clockMs += 1000 * FRAME_S;
      ticks = 0;
      run();
      await drain();
    };
    for (let i = 0; i < 600 && !play.ready; i++) await tick(() => play.frame({}, FRAME_S, clockMs));
    if (!play.ready) throw new Error("V4 never had the car");
    field.startRace(true);
    play.respawn();
    car.aiAutopilot = true;

    // How hard the contacts were, and how often each AI car had its middle a metre off the road (`check`)
    const hits: number[] = [];
    const offs = cars.map(() => ({ n: 0, untilS: 0 }));
    if (checked) {
      const f = field as unknown as { reportOutsideContact(a: number, b: number, closingMs: number): void };
      const report = f.reportOutsideContact.bind(field);
      f.reportOutsideContact = (a, b, closingMs) => (hits.push(closingMs), report(a, b, closingMs));
    }

    const stops = new Map<string, string>();
    const laps = new Map<string, number>();
    let status = field.status();
    let raced = 0;
    while (!status.resultsFinal && raced < MAX_FRAMES) {
      raced++;
      await tick(() => {
        const race_ = field as InstanceType<typeof V4AiField>;
        const waits = race_.startWaits(FRAME_S);
        const simDtS = clock.frameDt(play.simTimeS(), FRAME_S);
        const stepped = !waits && !race_.playerFrozen;
        const tel = play.controller.sabHud?.getSnapshot();
        const inputs = hold.inputsFor({}, stepped ? "free" : "frozen", tel ? tel.speedKmh / 3.6 : 0, tel ? tel.gear !== 0 : false);
        play.frame(inputs, waits ? 0 : FRAME_S, clockMs);
        link.drivePlayer({ vehicle, line: car.racingLineId ?? "f1", coolDownCapMs: null }, play.stats.spawns);
        env.update(simDtS, race_.sims());
        car.inRace = race_.raceRulesActive;
        if (stepped) advanceSessionCar(car, () => play.followPose ?? null, FRAME_S, inputs);
        race_.update(simDtS);
        status = race_.status();
      });
      for (const [i, row] of status.standings.entries()) {
        // Its place as it began a new lap (the order at the end of the one before)
        if (laps.has(row.driverCode) && row.lap > laps.get(row.driverCode)!) note("lap", [row.driverCode, row.lap, i + 1]);
        laps.set(row.driverCode, row.lap);
        const now = `${row.pitStops ?? 0} ${row.compound} ${row.inPit ? "in the lane" : "out"}`;
        if (stops.get(row.driverCode) !== now) {
          if (stops.has(row.driverCode)) note("pit", [row.driverCode, row.lap, now]);
          stops.set(row.driverCode, now);
        }
      }
      if (checked) {
        for (const [i, c] of cars.entries()) {
          if (Math.abs(c.lateralOffsetM) < track.getSampleAtDistance(c.sMeters).width / 2 + 1 || c.worldVelocity.length() < 5) continue;
          if (raced * FRAME_S > offs[i].untilS) offs[i].n++;
          offs[i].untilS = raced * FRAME_S + 2;
        }
      }
      if (raced % STANDINGS_FRAMES === 0) note("standings", plain(status.standings));
    }
    note("contacts", { ...(field as unknown as { contactCheck: object }).contactCheck });
    note("results", plain({ results: status.results ?? null, standings: status.standings, final: status.resultsFinal }));
    barrier = true;
    const state = await transport.stateHash();
    barrier = false;
    note("state", state);
    if (outDir) writeFileSync(path.join(outDir, `${race.name}.jsonl.gz`), gzipSync(out.join("\n") + "\n"));
    if (checked) {
      const ai = status.standings.filter((r) => !r.isPlayer);
      const lead = Math.max(...status.standings.map((r) => r.raceDistM ?? 0));
      const worn = Math.max(...cars.map((c) => c.tyreWearToCliff()));
      const best = Math.min(...ai.map((r) => r.bestLapMs ?? Infinity));
      const check = (field as unknown as { contactCheck: Record<string, unknown> }).contactCheck;
      console.log(
        JSON.stringify({
          race: race.name,
          final: status.resultsFinal,
          raceMin: Math.round((raced * FRAME_S) / 6) / 10,
          ai: ai.length,
          finished: ai.filter((r) => r.finished).length,
          out: ai.filter((r) => r.retired).map((r) => r.dnfReason ?? "?"),
          lapped: ai.filter((r) => !r.retired && lead - (r.raceDistM ?? 0) > track.totalLengthM).length,
          lastGapS: Math.round(Math.max(...ai.filter((r) => !r.retired).map((r) => r.gapToLeaderS))),
          bestS: Math.round(best / 10) / 100,
          stops: ai.map((r) => r.pitStops ?? 0).join(""),
          tyreToCliff: Math.round(worn * 100) / 100,
          cars: Object.fromEntries(
            [...new Set(models)].map((id) => {
              const of = status.standings.map((r, i) => ({ r, place: i + 1 })).filter(({ r }) => !r.isPlayer && r.carId === id);
              return [id, { places: of.map((o) => o.place).join(" "), bestS: Math.round(Math.min(...of.map(({ r }) => r.bestLapMs ?? Infinity)) / 10) / 100, offs: offs.reduce((n, o, i) => n + (models[i] === id ? o.n : 0), 0) }];
            }),
          ),
          hits: { over1: hits.filter((h) => h >= 1).length, over3: hits.filter((h) => h >= 3).length },
          contacts: Object.fromEntries(Object.entries(check).filter(([, v]) => typeof v === "number")),
          tookS: Math.round((Date.now() - started) / 1000),
        }),
      );
      field.dispose();
      await play.dispose();
      channel.port1.close();
      channel.port2.close();
      continue;
    }
    const order = status.standings.map((r) => `${r.driverCode}${r.pitStops ? `(${r.pitStops} ${r.compound})` : ""}${r.retired ? " out" : ""}`);
    console.log(
      `${race.name}: ${raced} frames, ${race.laps} laps, final ${status.resultsFinal}, ${fieldCommands} field commands (${cappedCommands} with a cap, ${caps_.digest("hex").slice(0, 12)}), ` +
        `${stops.size} cars, state ${state.slice(0, 12)}, ${out.length} lines, ${((Date.now() - started) / 1000).toFixed(0)} s\n  ${order.join(" ")}`
    );
    field.dispose();
    await play.dispose();
    channel.port1.close();
    channel.port2.close();
  }
}

if (mode === "compare" && args.length === 2) compare(args[0], args[1]);
else if ((mode === "record" && args.length === 1) || checked?.length) {
  record(checked ? null : args[0]).then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    }
  );
} else {
  console.log("usage: v4-race-record.ts record <dir> [--races=a,b] [--ai=9] [--seed=7] | compare <reference> <dir>");
  process.exit(2);
}
