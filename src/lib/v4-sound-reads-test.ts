/**
 * Every reading of the car the sounds are made from is V4's while V4 drives, and moves with it:
 *
 *   npx tsx src/lib/v4-sound-reads-test.ts
 *
 * The fields are taken from the sound code itself (CarAudio.ts, contact-acoustics.ts) and the session's cues, so a new
 * one is asked for here too. Two V4 frames of the same car, different in everything, go through the page's bridge over a
 * TS car whose every reading is watched: a field that is the same in both stands still; one that was read from the TS
 * car is the page's own. Each list holds names, not a count: a field on it needs a reason, and one that leaves it goes.
 */
import { readFileSync } from "node:fs";
import type { CarTelemetry } from "@/types/f1";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { AERO_QUEUE_FLAG, HUD_FLAG } from "./sim/transport/abi";
import { V4Driveline } from "./v4-driveline";
import { V4Turbo } from "./v4-turbo";
import { V4VisualBridge, type V4HudRaw, type V4HudReadings, type V4PoseLike, type V4VisualBase } from "./v4-visual-bridge";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

/** V4 publishes no traction-control cut, so the engine's note doesn't dip with it (its own sound goes by V4's lamp) */
const STANDING = ["liveTuner.tcCutFraction"];
/** The same on both cars: the brake bias is the dial V4 is sent, the model is the one it runs; who drives and the race are the page's */
const FROM_THE_PAGES_CAR = ["aiAutopilot", "f12026.carId", "liveTuner.brakeBiasPct", "race"];

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const fields = new Set<string>();
const take = (source: string, name: string) => {
  for (const [, field, inner] of source.matchAll(new RegExp(`\\b${name}\\.(\\w+)(?:\\?\\.(\\w+))?`, "g"))) {
    fields.add((field === "liveTuner" || field === "f12026") && inner ? `${field}.${inner}` : field);
  }
};
const carAudio = read("./sim/CarAudio.ts");
take(carAudio, "telemetry");
const body = carAudio.indexOf("private bodyworkLevel(");
take(carAudio.slice(body, carAudio.indexOf("\n  }", body)), "t");
const sides = carAudio.indexOf("private kerbSides(");
take(carAudio.slice(sides, carAudio.indexOf("\n  }", sides)), "t");
const contact = read("./sim/contact-acoustics.ts");
take(contact.slice(contact.indexOf("public update(")), "t");
// The session's cues (drive-session.ts, "Cues:"): `tc` is the driven car
const session = read("./drive-session.ts");
const cues = session.slice(session.indexOf("const tc = v4CarTel ?? physics.telemetry;"));
take(cues.slice(0, cues.indexOf("flagCues.update(")).replace(/tc\.f12026\./g, "tc.f12026?."), "tc");
fields.delete("f12026");
fields.delete("liveTuner");
const names = [...fields].sort();
check("the sounds' readings found in their code", names.length >= 24 && ["rpm", "turboBoostBar", "driveshaftTorqueNm", "tireDirtyLevel", "wheelSurfaces", "suspensionVelocityMs", "f12026.tcActive", "f12026.CHANGED_DRS_OPEN"].every((n) => fields.has(n)), names.join(" "));

// The TS car: every reading of it is noted
let asked = new Set<string>();
const watched = <T extends object>(of: T, prefix = ""): T =>
  new Proxy(of, {
    get(target, key) {
      if (typeof key === "string") asked.add(prefix + key);
      return Reflect.get(target, key) as unknown;
    },
  });
const shadow = watched({
  ...Object.fromEntries(names.filter((n) => !n.includes(".")).map((n) => [n, 0])),
  f12026: watched({ carId: "lc-lmdh", performanceMode: "RAC" }, "f12026."),
  liveTuner: watched({ brakeBiasPct: 52, tcCutFraction: 0.4, engineMap: 1 }, "liveTuner."),
  guideMassKg: 1100,
}) as unknown as CarTelemetry;

const profile = VEHICLE_MODELS["lc-lmdh"].simProfile!;
const bridge = new V4VisualBridge();
bridge.turbo = new V4Turbo(profile.config);
bridge.driveline = new V4Driveline(profile.config, true);
const base = { telemetry: shadow, tyreVisuals: undefined, maxSteerAngleRad: 0.4 } as unknown as V4VisualBase;

/** A frame of V4's: `on` in the grass and over the kerbs at speed, else out of the pit box on its motor */
function frame(timeS: number, on: boolean, codes: number[]): CarTelemetry {
  const n = on ? 1 : 0;
  const four = (a: number, b: number) => new Float32Array(4).fill(on ? b : a);
  const pose = {
    speedKmh: on ? 180 : 12, rpm: on ? 7200 : 900, gear: on ? 4 : 1, throttle: on ? 1 : 0.2, brake: on ? 0.3 : 0, steerAngle: 0, activeAeroMode: n,
    brakeDiscTempC: four(200, 480), wheelSpinRad: four(1, 2), wheelHubY: four(0.3, 0.32), surfaceCodes: new Uint8Array(codes), wheelSlipNorm: four(0.1, 0.8),
    vel: new Float32Array([0, 0, on ? 50 : 3]),
  };
  const hud = {
    mgukPowerKw: on ? 50 : 20, ersBatteryPercent: 60, steering: 0, wheelSlipRatios: [...four(0.01, 0.09)], wheelSlipAnglesDeg: [...four(0.5, 4)], wheelLoadsN: [...four(2600, 5200)],
    engineStalled: false, trackDistanceM: on ? 900 : 20, suspensionTravelMm: [...four(20, 20 + 5 * Math.sin(timeS * 9))],
  };
  const raw = { simTimeS: timeS, flagBits: on ? HUD_FLAG.TC_ACTIVE : 0, aeroQueueBits: on ? AERO_QUEUE_FLAG.OPEN | AERO_QUEUE_FLAG.AVAILABLE : 0, wheelRpm: four(100, 1500), brakeBiasFront: 0.52, waterDepthMm: 0, marblePickup: four(0, 0.2) };
  bridge.update(pose as unknown as V4PoseLike, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, base, null, 1 / 60, hud as unknown as V4HudReadings, raw as unknown as V4HudRaw);
  return bridge.telemetry!;
}
const value = (t: CarTelemetry, name: string): string => {
  const [outer, inner] = name.split(".") as [keyof CarTelemetry, string | undefined];
  const v = t[outer] as unknown;
  return JSON.stringify(inner ? (v as Record<string, unknown> | undefined)?.[inner] : ArrayBuffer.isView(v) ? [...(v as Float32Array)] : v) ?? "undefined";
};
const reading = (t: CarTelemetry) => {
  const from = new Set<string>();
  const values = new Map<string, string>();
  for (const n of names) {
    asked = new Set();
    values.set(n, value(t, n));
    // (the two views read their own inner names through; the outer one is the bridge's)
    if (asked.has(n)) from.add(n);
  }
  return { from, values };
};

let t = 0;
for (let k = 0; k < 30; k++) frame((t += 1 / 60), false, [4, 4, 4, 4]);
const still = reading(frame((t += 1 / 60), false, [4, 4, 4, 4]));
for (let k = 0; k < 60; k++) frame((t += 1 / 60), true, [5, 1, 5, 1]);
const going = reading(frame((t += 1 / 60), true, [5, 1, 5, 1]));
const stalled = (() => {
  bridge.update(
    { speedKmh: 0, rpm: 0, gear: 1, throttle: 0, brake: 0, steerAngle: 0, activeAeroMode: 0, brakeDiscTempC: [0, 0, 0, 0], wheelSpinRad: [0, 0, 0, 0], wheelHubY: [0, 0, 0, 0], vel: [0, 0, 0] } as unknown as V4PoseLike,
    { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, base, null, 1 / 60, { mgukPowerKw: 0, ersBatteryPercent: 60, engineStalled: true } as unknown as V4HudReadings, { simTimeS: t + 1 / 60, flagBits: HUD_FLAG.ENGINE_STALLED } as unknown as V4HudRaw
  );
  return bridge.telemetry!.engineStalled;
})();

const own = new Set([...still.from, ...going.from]);
check("the readings from the page's own car are the four that are the same on both", [...own].sort().join() === FROM_THE_PAGES_CAR.join(), [...own].sort().join(" ") || "none");
const standing = names.filter((n) => !own.has(n) && (n === "engineStalled" ? stalled !== true : still.values.get(n) === going.values.get(n)));
check("no other reading stands still but the traction control's cut", standing.join() === STANDING.join(), standing.join(" ") || "none");
check("none is a number that is not one", names.every((n) => !/NaN/.test(going.values.get(n)!) && going.values.get(n) !== "null" && (own.has(n) || going.values.get(n) !== "undefined")), names.filter((n) => going.values.get(n) === "null" || going.values.get(n) === "undefined").join(" "));

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} sound reading checks passed.`);
process.exit(failures ? 1 : 0);
