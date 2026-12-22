/**
 * The driving layouts' once-per-commit readings under V4, whose store hands back one telemetry object updated in place
 * (sab-hud-source.ts): Blade's rev lights and the pedal bars follow every frame, not the first one, and every such
 * reading in the driving layouts keys on more than the object.
 *
 * Run: npx tsx src/components/hud/hot-hud-mirror-test.ts
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { CarTelemetry } from "@/types/f1";
import { HudFrame, HudFrameView, SimSharedBufferView } from "@/lib/sim/transport/abi";
import { revRangeFor } from "@/lib/sim/rev-range";
import { SabHudRuntime } from "./sab-hud-source";
import { HotHudWriter, type HotNode } from "./hot-hud-writer";

const here = path.dirname(new URL(import.meta.url).pathname);
// Blade reaches a CSS module that only a bundler loads; under tsx it only has to resolve to something
const req = createRequire(path.join(here, "hot-hud-mirror-test.ts"));
(req as unknown as { extensions: Record<string, (m: { exports: unknown }) => void> }).extensions[".css"] = (m) => {
  m.exports = { default: "" };
};
const { pedalsOf } = req("./PedalBars") as typeof import("./PedalBars");
const { ledsOf } = req("./styles/BladeHud") as typeof import("./styles/BladeHud");
let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const F = HudFrame.f;
function baseTelemetry(): CarTelemetry {
  const q = (): [number, number, number, number] => [0, 0, 0, 0];
  return {
    speedKmh: 0, speedMs: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0,
    longitudinalG: 0, lateralG: 0, verticalG: 0, altitudeM: 0, trackElevationM: 0, airDensityKgM3: 1.2,
    activeAeroMode: "Z_MODE", autoXMode: false, downforceN: 0, downforceKgf: 0, frontDownforceN: 0, rearDownforceN: 0,
    groundEffectFactor: 0, dragN: 0, icePowerKw: 0, mgukPowerKw: 0, totalPowerKw: 0, ersBatteryPercent: 0,
    manualOverrideActive: false, boostRemainingS: 0, turboBoostBar: 0, fuelKg: 0,
    tireSlipRatio: q(), wheelSlipRatios: q(), wheelSlipAnglesDeg: q(), wheelLoadsN: q(), wheelRideHeightsMm: q(),
    suspensionTravelMm: q(), suspensionVelocityMs: q(), tireTempsC: q(), tireWearPct: q(), tireGripFactor: q(), brakeTempsC: q(),
    wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"], onKerbLeft: false, onKerbRight: false, offTrack: false, surface: "asphalt",
    trackDistanceM: 0, trackProgress: 0, lateralOffsetM: 0, gapToRacingLineM: 0, headingErrorRad: 0, targetCornerSpeedKmh: 0,
    brakingUrgency: 0, currentSector: 1, currentTurnNumber: 0, currentTurnName: "", bankingDeg: 0, slopePercent: 0,
    lapCount: 0, currentLapTimeMs: 0, lastLapTimeMs: null, bestLapTimeMs: null, sectorTimesMs: [0, 0, 0],
    bestSectorTimesMs: [null, null, null], topSpeedThisLapKmh: 0, allTimeTopSpeedKmh: 0, aiAutopilot: false,
  };
}

const node = (): HotNode & { text: string } => {
  const n = { text: "", textContent: "" as string | null, style: { setProperty() {}, removeProperty() {} }, setAttribute() {}, removeAttribute() {} };
  Object.defineProperty(n, "textContent", { get: () => n.text, set: (v: string | null) => (n.text = v ?? "") });
  return n as unknown as HotNode & { text: string };
};

const sab = SimSharedBufferView.create(true);
const rt = new SabHudRuntime(sab, baseTelemetry(), { scheduler: null });
const writer = new HotHudWriter(rt.getSnapshot());
writer.attach(rt);
const range = revRangeFor("amg-gt3");
const lights = node();
const throttle = node();
writer.bind(lights, { current: [{ to: "text", read: (c) => ledsOf(c, range).lit }] });
writer.bind(throttle, { current: [{ to: "text", read: (c) => pedalsOf(c.t).throttle.toFixed(2) }] });

const frame = new HudFrameView(sab.view, 0);
const seen: string[] = [];
const rpms = [3000, 5900, 6575, 7250, 6000];
for (let i = 0; i < rpms.length; i++) {
  const slot = sab.backSlot("hud");
  frame.base = sab.hudOffset(slot);
  frame.set(F.tick_seq, i + 1);
  frame.set(F.rpm, rpms[i]);
  frame.set(F.throttle, i / 4);
  frame.set(F.clutch, 1);
  sab.publish("hud", slot);
  rt.poll();
  seen.push(`${lights.text}/${throttle.text}`);
}
check("the store hands back one object (the case these readings must survive)", rt.getSnapshot() === writer.ctx.t);
// Blade's eight lights a strip; before the fix every frame showed the first one's: 0,0,0,0,0
check("Blade's rev lights follow every frame's rpm (AMG GT3 range 5900-7250)", seen.map((s) => s.split("/")[0]).join() === "0,0,4,8,1", seen.join(" "));
check("the pedal bars follow every frame's throttle", seen.map((s) => s.split("/")[1]).join() === "0.00,0.25,0.50,0.75,1.00", seen.join(" "));

// Every once-per-commit reading in the driving layouts keys on more than the telemetry object
for (const f of ["PedalBars.tsx", "styles/BladeHud.tsx", "styles/BladeOrder.tsx"]) {
  const src = readFileSync(path.join(here, f), "utf8");
  const caches = [...src.matchAll(/let (\w+Seen): CarTelemetry \| null/g)].map((m) => m[1]);
  const unkeyed = caches.filter((name) => {
    const at = src.indexOf(`${name} = `);
    const block = src.slice(Math.max(0, at - 300), at);
    return !/hotTickSeq\(\)/.test(block);
  });
  check(`${f}: every telemetry-object cache also keys on the writer's tick`, unkeyed.length === 0, unkeyed.join(","));
}

writer.dispose();
console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
