/**
 * The turbo boost the page works out from V4's engine speed and pedal (v4-turbo.ts), against the car's own law:
 *
 *   npx tsx src/lib/v4-turbo-test.ts
 *
 * Each car with a turbo is driven on a flat pad through a trace of the pedals and its gears. Once a 60 Hz frame its
 * engine speed, pedals, gear, speed and motor power go through the page's bridge as V4's would, and the boost pressure
 * must be the one the car's own telemetry gives. Then the wastegate, an engine map, a pause, a respawn, a flashback, a
 * car without a turbo, and no allocation.
 */
import v8 from "node:v8";
import vm from "node:vm";
import type { VehicleModelId } from "@/types/f1";
import { createFlatTestTrack } from "../../scripts/lib/flat-track";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { pctScale } from "./sim/car-setup";
import { F12026CarSim } from "./sim/f12026-car/F12026CarSim";
import { turboSteadyBoost } from "./sim/f12026-car/F12026CarConfig";
import { TURBO_IN, V4Turbo } from "./v4-turbo";
import { V4VisualBridge, type V4HudRaw, type V4HudReadings, type V4PoseLike, type V4VisualBase } from "./v4-visual-bridge";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

{
  // (first, on fresh code: the game has one car to a page, this file has fifteen)
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  const turbo = new V4Turbo(VEHICLE_MODELS.lc26.simProfile!.config);
  const go = (n: number) => {
    const i = turbo.in;
    for (let k = 0; k < n; k++) {
      i[TURBO_IN.TIME] += 1 / 60;
      i[TURBO_IN.RPM] = 9000 + 2000 * Math.sin(k * 0.01);
      i[TURBO_IN.THROTTLE] = 0.5 + 0.5 * Math.sin(k * 0.03);
      i[TURBO_IN.BRAKE] = Math.max(0, -Math.sin(k * 0.03));
      i[TURBO_IN.GEAR] = 2 + ((k >> 6) & 3);
      i[TURBO_IN.SPEED] = 50;
      i[TURBO_IN.MOTOR_KW] = 300 * Math.sin(k * 0.02);
      i[TURBO_IN.SOC] = 0.5;
      i[TURBO_IN.WASTEGATE] = 1;
      turbo.step();
    }
  };
  go(60_000);
  let least = Infinity;
  for (let w = 0; w < 6; w++) {
    gc();
    const before = process.memoryUsage().heapUsed;
    go(20_000);
    least = Math.min(least, (process.memoryUsage().heapUsed - before) / 20_000);
  }
  check("a frame's boost allocates no object: a few boxed numbers at most (< 64 B)", least < 64, `${least.toFixed(1)} B`);
}

const DT = 1 / 120;
const track = createFlatTestTrack(30_000, 3000);
/** [until (s), throttle, brake] */
const TRACE: readonly (readonly [number, number, number])[] = [
  [6, 1, 0], [8, 0, 1], [9, 0, 0], [12, 0.5, 0], [13, 1, 0], [13.4, 0, 0], [16, 1, 0], [18, 0.25, 0], [20, 0.7, 0], [23, 0, 0.5], [30, 1, 0],
];

/** The car after `seconds` more at a pedal, for a trace of its own */
interface Drive {
  worst: number;
  worstInShift: number;
  mean: number;
  top: number;
  worstAt: string;
}

/** A car's own telemetry read as V4's pose and HUD frame, through the page's bridge */
class Page {
  readonly bridge = new V4VisualBridge();
  private readonly raw = { simTimeS: 0, flagBits: 0, wheelRpm: new Float32Array(4), brakeBiasFront: 0.6, waterDepthMm: 0 };
  private readonly pose = {
    speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, steerAngle: 0, activeAeroMode: 0,
    brakeDiscTempC: new Float32Array(4), wheelSpinRad: new Float32Array(4), wheelHubY: new Float32Array(4), surfaceCodes: new Uint8Array(4),
    wheelSlipNorm: new Float32Array(4), vel: new Float32Array(3),
  };
  constructor(readonly profile: NonNullable<(typeof VEHICLE_MODELS)[VehicleModelId]["simProfile"]>, boostPct: number) {
    this.bridge.turbo = profile.config.engine.turbo ? new V4Turbo(profile.config) : null;
    this.bridge.wastegateShare = pctScale(boostPct);
  }
  read(sim: F12026CarSim, timeS: number): number {
    const c = sim.telemetry;
    const { pose, raw } = this;
    pose.speedKmh = c.speedKmh;
    pose.rpm = c.rpm;
    pose.gear = c.gear;
    pose.throttle = c.throttle;
    pose.brake = c.brake;
    raw.simTimeS = timeS;
    raw.wheelRpm.fill(((c.driveshaftRadS ?? 0) * 30) / Math.PI);
    raw.brakeBiasFront = sim.vehicle.dynamicBrakeBias;
    const base = { telemetry: c, tyreVisuals: undefined, maxSteerAngleRad: 0.4 };
    const hud = { mgukPowerKw: c.mgukPowerKw, ersBatteryPercent: c.ersBatteryPercent, steering: 0 };
    this.bridge.update(pose as unknown as V4PoseLike, AT, UPRIGHT, base as unknown as V4VisualBase, null, 1 / 60, hud as unknown as V4HudReadings, raw as unknown as V4HudRaw);
    return this.bridge.telemetry!.turboBoostBar;
  }
}
const AT = { x: 0, y: 0, z: 0 };
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

function start(id: VehicleModelId, boostPct = 0, engineMap?: number): { sim: F12026CarSim; page: Page } {
  const profile = VEHICLE_MODELS[id].simProfile!;
  const sim = new F12026CarSim(track, null, profile);
  if (boostPct !== 0) sim.applyChassisSetup({ ...sim.getChassisSetup(), turboBoostPct: boostPct });
  sim.autoGearbox = true;
  if (engineMap !== undefined) sim.setLiveTuner({ engineMap });
  sim.teleportToDistance(1000, 35);
  return { sim, page: new Page(profile, boostPct) };
}

function drive(id: VehicleModelId, boostPct = 0, engineMap?: number): Drive {
  const { sim, page } = start(id, boostPct, engineMap);
  const out: Drive = { worst: 0, worstInShift: 0, mean: 0, top: 1, worstAt: "" };
  let n = 0;
  let gear = 0;
  let shiftAt = -1;
  let throttle = 0;
  let brake = 0;
  for (let t = 0, f = 0; t < TRACE.at(-1)![0]; t += DT, f++) {
    // (the page hands the pedals over once a frame, two of these steps)
    if (f % 2 === 0) [, throttle, brake] = TRACE.find((p) => t < p[0]) ?? TRACE.at(-1)!;
    sim.step(DT, { throttle, brake });
    if (f % 2 === 0) continue;
    const c = sim.telemetry;
    const bar = page.read(sim, t);
    if (c.gear !== gear) shiftAt = t;
    gear = c.gear;
    out.top = Math.max(out.top, c.turboBoostBar);
    // (from the first second on: the car settles on the road before it)
    if (t < 1) continue;
    const d = Math.abs(bar - c.turboBoostBar);
    out.mean += d;
    n++;
    if (t - shiftAt < SHIFT_S) out.worstInShift = Math.max(out.worstInShift, d);
    else if (d > out.worst) {
      out.worst = d;
      out.worstAt = `t ${t.toFixed(2)} rpm ${Math.round(c.rpm)} pedal ${c.throttle.toFixed(2)} brake ${c.brake.toFixed(2)} gear ${c.gear}: ${bar} for ${c.turboBoostBar}`;
    }
  }
  out.mean /= n;
  return out;
}
/** A gear change's moment is known to a frame only, and the blip and the generator's share start and end with it */
const SHIFT_S = 0.35;
const NEAR = 0.02 + 1e-9;
const NEAR_IN_SHIFT = 0.07 + 1e-9;

const turboCars = (Object.keys(VEHICLE_MODELS) as VehicleModelId[]).filter((id) => VEHICLE_MODELS[id].simProfile?.turbo);
check("the cars with a turbo", turboCars.length >= 11 && ["lc26", "lc25", "nissan-r32-jtcc", "ferrari-488-gte"].every((id) => turboCars.includes(id as VehicleModelId)), turboCars.join(" "));
for (const id of turboCars) {
  const r = drive(id);
  check(
    `${id}: the car's own boost (up to ${r.top.toFixed(2)} bar) within 0.02, within 0.07 in a gear change`,
    r.top > 1.5 && r.worst <= NEAR && r.worstInShift <= NEAR_IN_SHIFT,
    `worst ${r.worst.toFixed(2)}, in a change ${r.worstInShift.toFixed(2)}, mean ${r.mean.toFixed(4)}; ${r.worstAt}`,
  );
}
{
  const r = drive("porsche-934-rsr", -30);
  const full = drive("porsche-934-rsr");
  check("a wastegate turned down 30 % holds the boost down, as the car's", r.worst <= NEAR && r.top < full.top - 0.3, `${r.top} for ${full.top}, worst ${r.worst.toFixed(2)}`);
  const m = drive("lc26", 0, 5);
  // (in first gear its brakes' share of the generator is a little less than read back)
  check("the LC26 on engine map 5, its softer pedal: within 0.03", m.worst <= NEAR + 0.01, `worst ${m.worst.toFixed(2)}; ${m.worstAt}`);
}
{
  // A pause, a respawn and a flashback
  const { sim, page } = start("nissan-r32-jtcc");
  let t = 0;
  let bar = 1;
  const go = (seconds: number, throttle: number) => {
    for (const to = t + seconds; t < to; t += 2 * DT) {
      sim.step(DT, { throttle });
      sim.step(DT, { throttle });
      bar = page.read(sim, t);
    }
  };
  go(4, 1);
  const made = bar;
  for (let k = 0; k < 600; k++) bar = page.read(sim, t - 2 * DT);
  check("a pause holds the boost (the sim's time stands)", made > 1.4 && bar === made, `${bar} for ${made}`);
  const turbo = VEHICLE_MODELS["nissan-r32-jtcc"].simProfile!.config.engine.turbo!;
  const steady = () => 1 + (turbo.displayMaxBoostBar * turboSteadyBoost(turbo, sim.telemetry.rpm)) / turbo.maxBoost;
  go(3, 0);
  page.bridge.reset();
  bar = page.read(sim, t);
  check("put down rolling: the steady boost for the engine speed", Math.abs(bar - steady()) < 0.006, `${bar} for ${steady().toFixed(3)}`);
  go(3, 0);
  bar = page.read(sim, t - 5);
  check("the sim's time gone back (a flashback): the same", Math.abs(bar - steady()) < 0.006, `${bar} for ${steady().toFixed(3)}`);
  const standing = start("nissan-r32-jtcc");
  standing.sim.teleportToDistance(1000, 0);
  for (let k = 0; k < 60; k++) standing.sim.step(DT, { brake: 1 });
  check("put down standing: none", standing.page.read(standing.sim, 1) === 1);
}
for (const id of ["amg-gt3", "liana", "f1-2007"] as const) {
  const { sim, page } = start(id);
  let off = 0;
  for (let k = 0; k < 600; k++) {
    sim.step(DT, { throttle: 1 });
    if (page.read(sim, k * DT) !== 1) off++;
  }
  check(`${id}: a car without a turbo stays at 1`, off === 0 && page.bridge.turbo === null);
}
console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} turbo checks passed.`);
process.exit(failures ? 1 : 0);
