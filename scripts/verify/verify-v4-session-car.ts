/**
 * The session's own car under V4 (ts-physics-out step 2): it follows V4's car 0 and is never integrated.
 *
 *   node scripts/verify/run-verify.mjs v4-session-car
 *
 * `advanceSessionCar` (v4-session-car.ts) is what drive-session.ts calls each frame; here it runs a real car on a flat
 * road, and then behind the simulation worker's stand-in as practice and online hold it, with every entry into the car's
 * integrator counted (the worker's run here too). The page's own wiring is checked in its source.
 */
import { readFileSync } from "node:fs";
import { createFlatTestTrack } from "../lib/flat-track";
import { loadCircuit } from "../lib/room-race-harness";
import { vehicleModelSpec } from "../../src/lib/cars/vehicle-models";
import { VehiclePhysics, type FollowedPose } from "../../src/lib/sim/f12026-car/VehiclePhysics";
import { createSimHost, type SimTransport } from "../../src/lib/sim/runtime/sim-host";
import { commandTransfer, eventTransfer, type SimEvent } from "../../src/lib/sim/runtime/sim-protocol";
import { SimRuntime } from "../../src/lib/sim/runtime/sim-runtime";
import { followPlacements } from "../../src/lib/sim/v4-field-car";
import { advanceSessionCar } from "../../src/lib/v4-session-car";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failures.push(name);
};

let integrations = 0;
const integrator = VehiclePhysics.prototype as unknown as Record<"step" | "substep", (...args: unknown[]) => unknown>;
for (const name of ["step", "substep"] as const) {
  const own = integrator[name];
  integrator[name] = function (this: unknown, ...args: unknown[]) {
    integrations++;
    return own.apply(this, args);
  };
}

const DT = 1 / 60;
const SPEED = 60;
const HUB_Y = 0.33;
/** V4's car 0 on the flat road's centre line, `z` m along it, at `SPEED` */
const poseAt = (z: number, y = 0): FollowedPose => ({
  pos: [0, y, z],
  quat: [0, 0, 0, 1],
  vel: [0, 0, SPEED],
  yawRate: 0,
  steerAngle: 0,
  speedKmh: SPEED * 3.6,
  rpm: 9000,
  throttle: 1,
  brake: 0,
  gear: 5,
  wheelSpinRad: [0, 0, 0, 0],
  wheelHubY: [y + HUB_Y, y + HUB_Y, y + HUB_Y, y + HUB_Y],
});

const track = createFlatTestTrack(4000, 400);
const makeCar = () => {
  const car = vehicleModelSpec("lc26").createSim(track, null);
  car.setOvertakingRules?.("straight-mode-2026");
  return car;
};

console.log("== Followed, never integrated");
{
  const stepped = makeCar();
  stepped.resetToStartGrid?.(false);
  integrations = 0;
  advanceSessionCar(stepped, null, DT, { throttle: 1 });
  check("control: a car that steps itself goes through the integrator", integrations > 0, `${integrations}`);

  const car = makeCar();
  car.resetToStartGrid?.(false);
  const z0 = car.sMeters;
  integrations = 0;
  let z = z0;
  const follow = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      z += SPEED * DT;
      advanceSessionCar(car, () => poseAt(z), DT, { throttle: 1 });
    }
  };
  // (600 m, over the start line, then a second clear of it)
  follow(600);
  const clock0 = car.telemetry.currentLapTimeMs;
  follow(60);
  check("660 frames under V4: not one entry into the integrator", integrations === 0, `${integrations}`);
  const off = Math.hypot(car.worldPosition.x, car.worldPosition.z - z);
  check("the car is where V4's is (within 5 cm)", off < 0.05, `${off.toFixed(4)} m`);
  check("…and at V4's place on the lap", Math.abs(car.sMeters - (z % 4000)) < 0.5, `${car.sMeters.toFixed(1)} of ${z.toFixed(1)}`);
  const t = car.telemetry;
  check("its telemetry has V4's speed and gear", Math.abs(t.speedKmh - SPEED * 3.6) < 0.01 && t.gear === 5, `${t.speedKmh.toFixed(1)} km/h, ${t.gear}`);
  const ran = (t.currentLapTimeMs - clock0) / 1000;
  check("its lap clock runs by the frames' time", Math.abs(ran - 1) < 0.005, `${ran.toFixed(3)} s`);

  const before = car.worldPosition.clone();
  const lapBefore = t.currentLapTimeMs;
  for (let i = 0; i < 60; i++) advanceSessionCar(car, () => null, DT, { throttle: 1 });
  check("no pose yet (a spawn on its way): it stands, and nothing is integrated", integrations === 0 && car.worldPosition.distanceTo(before) === 0 && car.telemetry.currentLapTimeMs === lapBefore);
}

console.log("\n== What only the car's own step wrote for the session");
{
  const car = makeCar();
  let racing = false;
  car.raceControl = {
    get racing() {
      return racing;
    },
    earnedAtDetection: () => true,
    aidsLocked: false,
  };
  car.resetToStartGrid?.(false);
  let z = car.sMeters;
  const follow = () => {
    z += SPEED * DT;
    advanceSessionCar(car, () => poseAt(z), DT, {});
  };
  follow();
  const t = car.telemetry;
  check("out of a race: overtakeRace off", t.overtakeRace === false);
  racing = true;
  follow();
  check("race control on: overtakeRace on", t.overtakeRace === true);
  check("the overtaking rules the car runs by", t.overtakingRules === "straight-mode-2026", `${t.overtakingRules}`);
  const weather = { waterMm: 0, wetness: 0, ambientC: 25, trackC: 35 } as unknown as Parameters<NonNullable<typeof car.setWeatherSample>>[0];
  car.setWeatherSample?.({ ...weather, lowGrip: true });
  follow();
  check("low grip declared: lowGrip on", t.lowGrip === true, `${t.lowGrip}`);
  car.setWeatherSample?.({ ...weather, lowGrip: false });
  follow();
  check("…and off again", t.lowGrip === false, `${t.lowGrip}`);
  // The window of the compound on: a change of compound shows in the next followed frame
  const windows: string[] = [];
  for (const compound of car.tyreCompounds ?? []) {
    car.tireCompound = compound;
    follow();
    windows.push(`${compound} ${t.tireOptimalTempC?.join("-")} ${t.tireOptimalPsi?.join("/")}`);
  }
  check("the fitted compound's window, per compound", windows.length > 1 && new Set(windows.map((w) => w.slice(w.indexOf(" ")))).size > 1, windows.join("; "));
}

console.log("\n== A followed car places nothing");
{
  const car = makeCar();
  let placed = 0;
  followPlacements(car, () => placed++);
  car.resetToStartGrid?.(false);
  placed = 0;
  let z = car.sMeters;
  for (let i = 0; i < 120; i++) {
    z += SPEED * DT;
    advanceSessionCar(car, () => poseAt(z, -50), DT, {});
  }
  check("V4's car far below the road: the followed car is not 'recovered', so V4's is not respawned by it", placed === 0, `${placed}`);
  advanceSessionCar(car, null, DT, {});
  check("control: the same car stepping itself there places itself, which respawned V4's", placed > 0, `${placed}`);
}

console.log("\n== Practice and online: the worker's stand-in, handed nothing");
{
  const circuit = loadCircuit("rwanda_official_short");
  if (!circuit) check("the local circuit is here (npm run fetch-dev-content)", false);
  else {
    /** 120 frames as drive-session.ts runs them, V4's car going down the road; `follow` false: as before this step */
    const drive = (follow: boolean) => {
      let wallMs = 0;
      let queue: SimEvent[] = [];
      const posted = new Set<string>();
      const listeners = new Set<(event: SimEvent) => void>();
      const runtime = new SimRuntime((event) => {
        if (event.type === "state" && event.wallMs === 0) event.wallMs = wallMs;
        const transfer = eventTransfer(event);
        queue.push(transfer ? structuredClone(event, { transfer }) : structuredClone(event));
      }, null);
      const transport: SimTransport = {
        shared: null,
        post: (command) => {
          posted.add(command.type);
          const transfer = commandTransfer(command);
          runtime.handle(transfer ? structuredClone(command, { transfer }) : structuredClone(command));
        },
        listen: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose: () => listeners.clear(),
      };
      const host = createSimHost(transport, () => wallMs);
      const car = host.adopt(vehicleModelSpec("lc26").createSim(circuit.track, circuit.root), "lc26", circuit.root);
      car.resetToStartGrid?.(false);
      const deliver = () => {
        const events = queue;
        queue = [];
        for (const event of events) for (const listener of listeners) listener(event);
      };
      // (a frame on the grid before the first step, as the page's: the worker takes a car that has not moved yet)
      deliver();
      host.endFrame(!follow);
      integrations = 0;
      let remoteFrames = 0;
      let s = car.sMeters;
      let at = car.worldPosition.clone();
      for (let frame = 0; frame < 120; frame++) {
        deliver();
        s += SPEED * DT;
        const { position, tangent } = circuit.track.getSampleAtDistance(s);
        const yaw = Math.atan2(tangent.x, tangent.z);
        const pose: FollowedPose = {
          ...poseAt(0),
          pos: [position.x, position.y, position.z],
          quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
          vel: [SPEED * Math.sin(yaw), 0, SPEED * Math.cos(yaw)],
          wheelHubY: [position.y + HUB_Y, position.y + HUB_Y, position.y + HUB_Y, position.y + HUB_Y],
        };
        at = position.clone();
        advanceSessionCar(car, follow ? () => pose : null, DT, { throttle: 1 });
        host.endFrame(!follow);
        if (host.remote) remoteFrames++;
        // (the worker's own timer between the frames: its clock runs the car it drives, sim-worker.ts)
        runtime.advance(DT);
        wallMs += DT * 1000;
      }
      const off = Math.hypot(car.worldPosition.x - at.x, car.worldPosition.z - at.z);
      host.dispose();
      return { entries: integrations, remoteFrames, posted, off };
    };
    const before = drive(false);
    check("control: handed the car, the worker takes it and integrates it", before.remoteFrames > 100 && before.entries > 100 && before.posted.has("inputs"), `${before.remoteFrames} frames, ${before.entries} entries`);
    const after = drive(true);
    check("followed: not one entry into the integrator, on the page or in the worker", after.entries === 0, `${after.entries}`);
    check("…the worker is never given the car, nor a frame's controls", after.remoteFrames === 0 && !after.posted.has("inputs"), [...after.posted].join(", "));
    check("…and the page's car is where V4's is (within 5 cm)", after.off < 0.05, `${after.off.toFixed(4)} m`);
  }
}

console.log("\n== The page's wiring");
{
  const page = readFileSync("src/lib/drive-session.ts", "utf8");
  check("drive-session never steps the session's car itself", !/\bphysics\.step\(/.test(page));
  check(
    "in every V4 drive (practice, online, an AI race) the car follows V4's pose",
    /if \(raceInWorker \|\| carStepped\) advanceSessionCar\(physics, v4Requested \? v4FollowPose : null, carDtS,/.test(page) && /const v4Requested = v4PhysicsRequested\(/.test(page)
  );
  check("under V4 the worker is never handed the car", /simHost\.endFrame\(!v4Requested && /.test(page) && page.split("simHost.endFrame(").length === 2);
  const records = [...page.matchAll(/lapRecorder\.update\(\{\s*telemetry: ([^,\n]+),/g)].map((m) => m[1]);
  check("every lap the recorder takes is V4's telemetry", records.length > 0 && records.every((r) => r === "v4CarTel!") && records.length === page.split("lapRecorder.update(").length - 1, records.join(", "));
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nThe session's car follows V4's and is never integrated.");
process.exit(0);
