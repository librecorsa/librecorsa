/**
 * How a controller steers under V4 (v4-pad-steer.ts), headlessly:
 *
 *  1. Every player gets `null` (no `pad_free_wheel: 1`, progressive recovery).
 *     `?padsteer=` reads `pure` and `a` to `g` (any case, spaces around them) as opt-in trials and nothing else; a test build's
 *     own variant stands when the address names none, and only there `?padsteer=today` turns it off.
 *  2. Without a variant, no argument and null give the same driver-aids JSON, byte for byte, for every car on every
 *     assist preset.
 *  3. With `a` or `b`, only the pad's `steering_rate` and `rate_increase_with_speed` change; with `c`, `d` or `e`, only
 *     the pad's steadying helper is added (full strength, half, full with a 1.5 return ratio); with `f`, only the pad's
 *     free wheel; with `g`, the pad's free wheel plus the explicit 0.95 trial front peak-slip target: the keyboard, its
 *     curve, the dials, the car's tables and the rest of the pad's settings are byte for byte as without it.
 *  4. Variant `a` steers as quickly as today at 300 km/h, quicker below (1.3× at 100 km/h, at most 1.7× at 60 km/h and
 *     3.6× at walking pace, 3.9× for the Legends car's 42° of lock; each car as its lock makes it), never more than 2 % slower up to 340 km/h, for every car and for the slowest, quickest, least and most speed-sensitive pad tunings.
 *     Variant `b` is 1.4× today at every speed. (The rate as V4 has it: lc-ai `steering_rate_mult`, mirrored here.)
 *  5. The page asks for the variant only when V4 is requested, and hands it to the one place the driver aids are made.
 *
 * Run: npx tsx src/lib/input/v4-pad-steer-test.ts
 */
import { readFileSync } from "node:fs";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../settings/player-settings";
import { serializeDriverAidsJson, type DriverAidsJson } from "../v4-aids-serializer";
import { serializeCarConfigJson } from "../v4-session-adapter";
import {
  padSteerController,
  v4PadSteerVariant,
  type V4PadSteerVariant,
  V4_PAD_FREE_WHEEL_FIELD,
  V4_PAD_RETURN_FIELD,
  V4_PAD_STEADY_FIELD,
  V4_PAD_STEER_DEFAULT,
  V4_PAD_STEER_A_SAME_KMH,
  V4_PAD_STEER_A_SPEED_EXP,
  V4_PAD_STEER_B_SCALE,
  V4_PAD_TARGET_SLIP_FIELD,
  V4_PAD_TARGET_SLIP_G,
} from "./v4-pad-steer";
import type { AssistPreset, VehicleModelId } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

// 1. The address
check("no address: null (progressive recovery, no pad_free_wheel: 1)", V4_PAD_STEER_DEFAULT === null && [null, "", undefined].every((q) => v4PadSteerVariant(q, null) === null));
check(
  "a build without NEXT_PUBLIC_V4_PAD_STEER, as the game's: null, and ?padsteer=today too",
  process.env.NEXT_PUBLIC_V4_PAD_STEER === undefined && v4PadSteerVariant("?sim=v4") === null && v4PadSteerVariant("?padsteer=today") === null
);
check("pure opts out of recovery", v4PadSteerVariant("?padsteer=PURE") === "pure");
check("?padsteer=a", v4PadSteerVariant("?sim=v4&padsteer=a") === "a");
check("?padsteer=B (any case)", v4PadSteerVariant("?padsteer=B") === "b");
check("?padsteer=%20b%20 (spaces)", v4PadSteerVariant("?padsteer=%20b%20") === "b");
check("URLSearchParams", v4PadSteerVariant(new URLSearchParams("padsteer=a")) === "a");
check("?padsteer=c, ?padsteer=D and ?padsteer=e", v4PadSteerVariant("?sim=v4&padsteer=c") === "c" && v4PadSteerVariant("?padsteer=D") === "d" && v4PadSteerVariant("?padsteer=e") === "e");
check("?padsteer=f and ?padsteer=F", v4PadSteerVariant("?sim=v4&padsteer=f") === "f" && v4PadSteerVariant("?padsteer=F") === "f");
check(
  "?padsteer=g, ?padsteer=G, spaces and URLSearchParams",
  v4PadSteerVariant("?sim=v4&padsteer=g") === "g" &&
    v4PadSteerVariant("?padsteer=G") === "g" &&
    v4PadSteerVariant("?padsteer=%20g%20") === "g" &&
    v4PadSteerVariant(new URLSearchParams("padsteer=g")) === "g"
);
check(
  "anything else or malformed, `today` too in the game's own build: null (never opts into f or g)",
  [
    "?padsteer=",
    "?padsteer=h",
    "?padsteer=gg",
    "?padsteer=g1",
    "?padsteer=0.95",
    "?padsteer=95",
    "?padsteer=t95",
    "?padsteer=true",
    "?padsteer=today",
    "?padsteer=1",
    "?padsteer=ab",
    "?padsteer=cd",
    "?padsteer=default",
    "?sim=v4",
  ].every((q) => v4PadSteerVariant(q, null) === null)
);
check("a test build's variant stands when the address names none", v4PadSteerVariant("?sim=v4", "c") === "c" && v4PadSteerVariant("", "c") === "c" && v4PadSteerVariant(null, "c") === "c");
check("the address overrides it, and there ?padsteer=today turns it off", v4PadSteerVariant("?padsteer=c", "f") === "c" && v4PadSteerVariant("?padsteer=g", "f") === "g" && v4PadSteerVariant("?padsteer=Today", "f") === null);

// 2-3. The driver-aids JSON
const vehicles = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
const presets: AssistPreset[] = ["assisted", "semi_pro", "pro"];
const levels = { tcLevel: 3, tc2Level: 4, tcSlipAngleLevel: 0, absLevel: 2 };
let sameWithout = true;
let onlyRate = true;
let onlySteady = true;
let detail = "";
for (const v of vehicles) {
  for (const preset of presets) {
    const settings = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: preset };
    const plain = serializeDriverAidsJson(v, settings, levels, true, false);
    if (serializeDriverAidsJson(v, settings, levels, true, false, null) !== plain) {
      sameWithout = false;
      detail ||= `${v} ${preset}`;
    }
    for (const variant of ["c", "d", "e", "f", "g", "pure"] as const) {
      const j = JSON.parse(serializeDriverAidsJson(v, settings, levels, true, false, variant)) as DriverAidsJson;
      const p = JSON.parse(plain) as DriverAidsJson;
      const c = j.steering.controller;
      const added = Object.keys(c).filter((k) => !(k in p.steering.controller));
      const changed = Object.keys(p.steering.controller).filter((k) => c[k] !== p.steering.controller[k]);
      const want = {
        pure: { pad_pure: true },
        c: { [V4_PAD_STEADY_FIELD]: 1 },
        d: { [V4_PAD_STEADY_FIELD]: 0.5 },
        e: { [V4_PAD_STEADY_FIELD]: 1, [V4_PAD_RETURN_FIELD]: 1.5 },
        f: { [V4_PAD_FREE_WHEEL_FIELD]: 1 },
        g: { [V4_PAD_FREE_WHEEL_FIELD]: 1, [V4_PAD_TARGET_SLIP_FIELD]: V4_PAD_TARGET_SLIP_G },
      }[variant];
      const ok =
        added.sort().join() === Object.keys(want).sort().join() && changed.length === 0 && Object.entries(want).every(([k, x]) => c[k] === x);
      for (const k of added) delete c[k];
      if (!ok || JSON.stringify(j) !== plain) {
        onlySteady = false;
        detail ||= `${v} ${preset} ${variant}: added ${added.join()}, changed ${changed.join()}`;
      }
    }
    for (const variant of ["a", "b"] as const) {
      const j = JSON.parse(serializeDriverAidsJson(v, settings, levels, true, false, variant)) as DriverAidsJson;
      const p = JSON.parse(plain) as DriverAidsJson;
      const changed = Object.keys(p.steering.controller).filter((k) => j.steering.controller[k] !== p.steering.controller[k]);
      j.steering.controller = p.steering.controller;
      const allowed = variant === "a" ? ["rate_increase_with_speed", "steering_rate"] : ["steering_rate"];
      if (JSON.stringify(j) !== plain || changed.sort().join() !== allowed.join()) {
        onlyRate = false;
        detail ||= `${v} ${preset} ${variant}: ${changed.join()}`;
      }
    }
  }
}
check(`no variant: no argument and null give the same bytes (${vehicles.length} cars × ${presets.length} presets)`, sameWithout, detail);
check("a or b changes the pad's rate and nothing else", onlyRate, detail);
check("pure adds only pad_pure, c, d or e add the pad's steadying fields (1; 0.5; 1 with return ratio 1.5), f its free wheel (1), g free wheel (1) + pad_target_slip (0.95), and nothing else", onlySteady, detail);
{
  const today = (JSON.parse(serializeDriverAidsJson(vehicles[0], DEFAULT_PLAYER_SETTINGS, levels, true, false)) as DriverAidsJson).steering.controller;
  const f = (JSON.parse(serializeDriverAidsJson(vehicles[0], DEFAULT_PLAYER_SETTINGS, levels, true, false, "f")) as DriverAidsJson).steering;
  const g = (JSON.parse(serializeDriverAidsJson(vehicles[0], DEFAULT_PLAYER_SETTINGS, levels, true, false, "g")) as DriverAidsJson).steering;
  const gOff = (JSON.parse(serializeDriverAidsJson(vehicles[0], { ...DEFAULT_PLAYER_SETTINGS, gamepadAssist: false }, levels, true, false, "g")) as DriverAidsJson).steering;
  const zeroSelfSteer = { ...DEFAULT_PLAYER_SETTINGS, padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, selfSteerStrength: 0 } };
  const fZero = (JSON.parse(serializeDriverAidsJson(vehicles[0], zeroSelfSteer, levels, true, false, "f")) as DriverAidsJson).steering.controller;
  const gZero = (JSON.parse(serializeDriverAidsJson(vehicles[0], zeroSelfSteer, levels, true, false, "g")) as DriverAidsJson).steering.controller;
  const defJson = (JSON.parse(serializeDriverAidsJson(vehicles[0], DEFAULT_PLAYER_SETTINGS, levels, true, false, v4PadSteerVariant("?sim=v4"))) as DriverAidsJson).steering.controller;
  check("today's pad settings and the new default have none of the fields", ![V4_PAD_STEADY_FIELD, V4_PAD_RETURN_FIELD, V4_PAD_FREE_WHEEL_FIELD, V4_PAD_TARGET_SLIP_FIELD].some((k) => k in today || k in defJson));
  check(
    "f keeps default target_slip (0.85) with no pad_target_slip; g keeps keyboard, target_slip (0.85), gamepadAssist=false, and selfSteer=0 free-wheel scaling intact",
    f.controller.target_slip === 0.85 &&
      !(V4_PAD_TARGET_SLIP_FIELD in f.controller) &&
      g.controller.target_slip === 0.85 &&
      g.controller[V4_PAD_FREE_WHEEL_FIELD] === 1 &&
      g.controller[V4_PAD_TARGET_SLIP_FIELD] === 0.95 &&
      !(V4_PAD_TARGET_SLIP_FIELD in g.keyboard) &&
      JSON.stringify(g.keyboard) === JSON.stringify(f.keyboard) &&
      gOff.gamepad_assist === false &&
      fZero[V4_PAD_FREE_WHEEL_FIELD] === 0 &&
      gZero[V4_PAD_FREE_WHEEL_FIELD] === 0 &&
      gZero[V4_PAD_TARGET_SLIP_FIELD] === 0.95
  );
  check(
    "padSteerController ignores malformed runtime variants without opting in",
    JSON.stringify(padSteerController({ steering_rate: 0.5, rate_increase_with_speed: 0 }, "h" as V4PadSteerVariant, 25)) ===
      '{"steering_rate":0.5,"rate_increase_with_speed":0}'
  );
}

// 4. The rate V4 steers the stick at (lc-ai driver_aids.rs `steering_rate_mult`)
function v4RateMult(speedMs: number, lockDeg: number, rate: number, rateIncreaseWithSpeed: number): number {
  const speedAdjusted = lockDeg / Math.min(65 / (Math.max(speedMs, 8) - 7.3) + 3.5, lockDeg);
  return Math.pow(speedAdjusted, rateIncreaseWithSpeed) * rate;
}
/** The most variant `a` may quicken a car at walking pace */
const A_MOST_AT_REST = 3.6;
/** But for the Legends car: its data gives it 42° of road-wheel lock (315° of rim on a 7.5:1 rack), the others at most 36° */
const A_MOST_OF: Partial<Record<VehicleModelId, number>> = { "legends-car": 3.9 };
const tunings = [
  { steeringRate: 0.5, speedSensitivity: 0.5 },
  { steeringRate: 0.2, speedSensitivity: 0 },
  { steeringRate: 2, speedSensitivity: 1 },
];
let aSame = true;
let aQuicker = true;
let aByLock = true;
let aSlower = 1;
let bScaled = true;
let aDetail = "";
for (const v of vehicles) {
  const lock = (JSON.parse(serializeCarConfigJson(v)) as { chassis: { maxRoadWheelDeg: number } }).chassis.maxRoadWheelDeg;
  for (const t of tunings) {
    const settings = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" as const, padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, ...t } };
    const ctl = (variant: "a" | "b" | null) =>
      (JSON.parse(serializeDriverAidsJson(v, settings, levels, true, false, variant)) as DriverAidsJson).steering.controller as {
        steering_rate: number;
        rate_increase_with_speed: number;
      };
    const today = ctl(null);
    const a = ctl("a");
    const b = ctl("b");
    const mult = (c: typeof today, kmh: number) => v4RateMult(kmh / 3.6, lock, c.steering_rate, c.rate_increase_with_speed);
    if (Math.abs(mult(a, V4_PAD_STEER_A_SAME_KMH) / mult(today, V4_PAD_STEER_A_SAME_KMH) - 1) > 1e-12) {
      aSame = false;
      aDetail ||= `${v} at ${V4_PAD_STEER_A_SAME_KMH} km/h`;
    }
    const at = (kmh: number) => mult(a, kmh) / mult(today, kmh);
    if (!(at(100) > 1.28 && at(100) < 1.31 && at(60) < 1.71 && at(0) < (A_MOST_OF[v] ?? A_MOST_AT_REST))) {
      aQuicker = false;
      aDetail ||= `${v}: ${at(0).toFixed(3)}× at 0, ${at(60).toFixed(3)}× at 60, ${at(100).toFixed(3)}× at 100 km/h`;
    }
    // As its lock makes it: (lock / the lock it needs at 300 km/h) to the power of the speed term `a` takes away
    const byLock = Math.pow(lock / (65 / (V4_PAD_STEER_A_SAME_KMH / 3.6 - 7.3) + 3.5), V4_PAD_STEER_A_SPEED_EXP);
    if (Math.abs(at(0) / byLock - 1) > 1e-3) {
      aByLock = false;
      aDetail ||= `${v}: ${at(0).toFixed(3)}× at 0, ${byLock.toFixed(3)}× by its ${lock.toFixed(1)}° of lock`;
    }
    for (let kmh = 0; kmh <= 340; kmh += 5) {
      aSlower = Math.min(aSlower, mult(a, kmh) / mult(today, kmh));
      if (Math.abs(mult(b, kmh) / mult(today, kmh) - V4_PAD_STEER_B_SCALE) > 1e-12) bScaled = false;
    }
  }
}
check(`a: as quick as today at ${V4_PAD_STEER_A_SAME_KMH} km/h, every car and tuning`, aSame, aDetail);
check("a: 1.3× today at 100 km/h, at most 1.7× at 60 and 3.6× at walking pace (the Legends car 3.9×)", aQuicker, aDetail);
check("a: at walking pace as each car's lock makes it, within 0.1 %", aByLock, aDetail);
check("a: never more than 2 % slower than today up to 340 km/h", aSlower > 0.98, `${aSlower.toFixed(4)}×`);
check(`b: ${V4_PAD_STEER_B_SCALE}× today at every speed`, bScaled);
check("a: a car with no lock keeps today's rate", JSON.stringify(padSteerController({ steering_rate: 0.5, rate_increase_with_speed: 0 }, "a", 0)) === '{"steering_rate":0.5,"rate_increase_with_speed":0}');

// 5. The page
const page = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
check("the page asks for a variant only under V4", /const v4PadSteer = v4Requested \? v4PadSteerVariant\(window\.location\.search\) : null;/.test(page));
const calls = page.match(/serializeDriverAidsJson\([^;]*\)/g) ?? [];
check("the page's driver aids carry it", calls.length === 1 && calls[0].includes(", clutch, v4PadSteer, ownNow)"), `${calls.length} call(s)`);

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
