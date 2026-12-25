/**
 * Which way V4's clutch reads: the frame's is the driver's pedal (1 pressed), telemetry's `clutch` the engagement
 * (1 engaged, types/f1.ts), the HUD's clutch bars the pedal again.
 *
 *   node scripts/verify/run-verify.mjs v4-clutch
 */
import { createSabHudSnapshot, SabHudRuntime } from "../../src/components/hud/sab-hud-source";
import { pedalsOf } from "../../src/components/hud/PedalBars";
import { createSimTelemetryModel, updateSimTelemetryModel } from "../../src/components/hud/sim-telemetry-model";
import { buildTelemetryPacket } from "../../src/lib/input/telemetry-out";
import { HudFrame, HudFrameView, SimSharedBufferView } from "../../src/lib/sim/transport/abi";
import { V4VisualBridge, type V4PoseLike, type V4VisualBase } from "../../src/lib/v4-visual-bridge";
import type { CarTelemetry } from "../../src/types/f1";

const F = HudFrame.f;
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The car the session starts from, its clutch engaged */
const telemetry = (): CarTelemetry => {
  const t = createSabHudSnapshot() as unknown as Record<string, unknown>;
  return {
    ...t,
    clutch: 1,
    speedKmh: 0,
    speedMs: 0,
    rpm: 0,
    gear: 0,
    throttle: 0,
    brake: 0,
    steering: 0,
    currentLapTimeMs: 0,
    lapCount: 0,
    ersBatteryPercent: 50,
    mgukPowerKw: 0,
    fuelKg: 40,
    activeAeroMode: "Z_MODE",
    brakeTempsC: [0, 0, 0, 0],
    tireTempsC: [0, 0, 0, 0],
    tireWearPct: [0, 0, 0, 0],
    tirePressuresPsi: [0, 0, 0, 0],
    wheelLoadsN: [0, 0, 0, 0],
    sectorTimesMs: [null, null, null],
    bestSectorTimesMs: [null, null, null],
  } as unknown as CarTelemetry;
};

const sab = SimSharedBufferView.create(true);
const rt = new SabHudRuntime(sab, telemetry(), { scheduler: null });
const frame = new HudFrameView(sab.view, 0);
let tick = 0;
/** One V4 frame with the clutch pedal at `pedal` */
const publish = (pedal: number) => {
  const slot = sab.backSlot("hud");
  frame.base = sab.hudOffset(slot);
  frame.set(F.tick_seq, ++tick);
  frame.set(F.clutch, pedal);
  sab.publish("hud", slot);
  rt.poll();
};

const pose: V4PoseLike = {
  vel: new Float32Array(3),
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
const base: V4VisualBase = { telemetry: telemetry(), maxSteerAngleRad: 0.4 };
const bridge = new V4VisualBridge();
const model = createSimTelemetryModel();
const extra = { car: "f12026-car", track: "rwanda_2026", maxRpm: 12000, limiterRpm: 13000, shiftRpm: 12300, gearCount: 8, yawRateRadS: 0, pitchRad: 0, rollRad: 0, nowMs: 0 };

for (const [name, pedal] of [["pedal up", 0], ["pedal down", 1], ["at the bite", 0.375]] as const) {
  console.log(`== ${name} (${pedal})`);
  publish(pedal);
  const hud = rt.getSnapshot();
  check("telemetry's clutch is the engagement", near(hud.clutch, 1 - pedal), `${hud.clutch}`);
  // (a copy: the layers are kept per telemetry object and tick)
  const bar = pedalsOf({ ...hud }).clutch;
  check(pedal === 0 ? "the clutch bar is empty" : pedal === 1 ? "the clutch bar is full" : "the clutch bar is at the pedal", near(bar, pedal), `${bar}`);
  updateSimTelemetryModel(model, hud, rt.raw);
  check("the sim-title HUD's bar is at the pedal", near(model.clutch, pedal), `${model.clutch}`);
  bridge.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, base, null, 1 / 60, hud, rt.raw);
  const sent = buildTelemetryPacket(bridge.telemetry!, extra).clutch;
  check("the telemetry feed sends V4's engagement, not the TS car's", near(sent, 1 - pedal), `${sent}`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nThe clutch reads the right way round.");
process.exit(0);
