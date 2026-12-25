/**
 * The V4 garage fields (car-setup.ts), their share codes (setup-share.ts) and the binary setup wire (setup-wire.ts):
 *
 *   npx tsx src/lib/sim/transport/setup-wire-test.ts
 *
 *  1. A setup saved before V4 (localStorage JSON, under the same key) loads with the six V4 fields at 0
 *  2. LC1- codes made before V4 (pinned, from the encoder as it was) decode with them at 0, and the same setups still
 *     encode to exactly those codes
 *  3. Non-zero V4 fields round-trip through LC1- codes, resolveSetupForCar and the wire
 *  4. NaN, infinite, missing and out-of-range values clamp; the wire refuses another format
 *  5. The car setup sheets: clampChassisToCarSheet keeps the V4 fields on the cars whose sheet has their sliders, sets
 *     them to 0 on the others, and what it keeps crosses the wire unchanged
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHASSIS_LIMITS,
  DEFAULT_CHASSIS_SETUP,
  V4_CHASSIS_KEYS,
  clampChassisSetup,
  loadChassisSetup,
  saveChassisSetup,
  type ChassisSetup,
} from "../car-setup";
import { clampChassisToCarSheet } from "../setup-sheet";
import { buildSharedSetup, decodeSetupShareCode, encodeSetupShareCode, parseSharedSetup, resolveSetupForCar } from "../setup-share";
import {
  SETUP_WIRE_BYTES,
  SETUP_WIRE_FIELDS,
  SETUP_WIRE_FIELDS_HASH,
  SETUP_WIRE_HEADER_BYTES,
  SETUP_WIRE_MAGIC,
  SETUP_WIRE_VERSION,
  decodeChassisSetupWire,
  encodeChassisSetupWire,
} from "./setup-wire";

const here = path.dirname(new URL(import.meta.url).pathname);
let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
function run(section: string, fn: () => void): void {
  const before = failures;
  try {
    fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}
const v4Zero = (c: Partial<ChassisSetup> | undefined) => V4_CHASSIS_KEYS.every((k) => (c?.[k] ?? 0) === 0);
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/** Setups as the share code tests had them, and the codes the encoder made for them before the V4 fields existed */
const LEGACY_CASES = [
  { vehicle: "lc26", name: "Monza low", chassis: { frontWingClicks: -6, rearWingClicks: -8, springFrontPct: 6, diffPreloadNm: 40 }, aero: "low_downforce", compound: "medium", tuner: { brakeBiasPct: 56.5, tcLevel: 3 } },
  { vehicle: "amg-gt3", chassis: { rideHeightFrontMm: -3, arbRearPct: 10, gearRatioSet: 1, fuelDeltaKg: 12 } },
  { vehicle: "lc-lmdh", name: "quali", chassis: { heaveSpringFrontPct: 10, heavePackerRearMm: 4, casterFrontDeg: 0.5 } },
  { vehicle: "ka100" },
] as const;
const LEGACY_CODES: readonly string[] = ["LC1-eyJ2IjoxLCJ2ZWhpY2xlIjoibGMyNiIsIm5hbWUiOiJNb256YSBsb3ciLCJjaGFzc2lzIjp7ImZyb250V2luZ0NsaWNrcyI6LTYsInJlYXJXaW5nQ2xpY2tzIjotOCwic3ByaW5nRnJvbnRQY3QiOjZ9LCJjb21wb3VuZCI6Im1lZGl1bSIsImFlcm8iOiJsb3dfZG93bmZvcmNlIiwidHVuZXIiOnsiYnJha2VCaWFzUGN0Ijo1Ni41LCJ0Y0xldmVsIjozfSwidGNTY2FsZSI6Mn0","LC1-eyJ2IjoxLCJ2ZWhpY2xlIjoiYW1nLWd0MyIsImNoYXNzaXMiOnsicmlkZUhlaWdodEZyb250TW0iOi0zLCJhcmJSZWFyUGN0IjoxMCwiZnVlbERlbHRhS2ciOjEyLCJnZWFyUmF0aW9TZXQiOjF9fQ","LC1-eyJ2IjoxLCJ2ZWhpY2xlIjoibGMtbG1kaCIsIm5hbWUiOiJxdWFsaSIsImNoYXNzaXMiOnsiaGVhdmVTcHJpbmdGcm9udFBjdCI6MTAsImhlYXZlUGFja2VyUmVhck1tIjo0LCJjYXN0ZXJGcm9udERlZyI6MC40fX0","LC1-eyJ2IjoxLCJ2ZWhpY2xlIjoia2ExMDAifQ"];

const V4_SET: Partial<ChassisSetup> = {
  heaveInerterFrontPct: 25,
  heaveInerterRearPct: -40,
  damperKneeFrontPct: -15,
  damperKneeRearPct: 60,
  diffRampPowerDeg: 7,
  diffRampCoastDeg: -12,
};

run("the six V4 fields: 0 by default, in the limits, in order", () => {
  check("V4_CHASSIS_KEYS", same(V4_CHASSIS_KEYS, ["heaveInerterFrontPct", "heaveInerterRearPct", "damperKneeFrontPct", "damperKneeRearPct", "diffRampPowerDeg", "diffRampCoastDeg"]));
  check("all 0 in DEFAULT_CHASSIS_SETUP", v4Zero(DEFAULT_CHASSIS_SETUP) && V4_CHASSIS_KEYS.every((k) => k in DEFAULT_CHASSIS_SETUP));
  const want: Record<string, [number, number]> = { heaveInerterFrontPct: [-100, 100], heaveInerterRearPct: [-100, 100], damperKneeFrontPct: [-50, 100], damperKneeRearPct: [-50, 100], diffRampPowerDeg: [-20, 20], diffRampCoastDeg: [-20, 20] };
  check("their ranges", V4_CHASSIS_KEYS.every((k) => CHASSIS_LIMITS[k].min === want[k][0] && CHASSIS_LIMITS[k].max === want[k][1]));
  check("the 55 fields before them unchanged in order, the V4 ones last", same(Object.keys(DEFAULT_CHASSIS_SETUP).slice(-6), V4_CHASSIS_KEYS) && Object.keys(DEFAULT_CHASSIS_SETUP).length === 61);
});

run("a setup saved before V4 loads with them at 0 (same storage key)", () => {
  const store = new Map<string, string>();
  const g = globalThis as { window?: unknown };
  g.window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } };
  try {
    // As the garage saved it before: every field it had, none of the V4 ones
    const saved: Record<string, number> = {};
    for (const k of Object.keys(DEFAULT_CHASSIS_SETUP)) if (!(V4_CHASSIS_KEYS as readonly string[]).includes(k)) saved[k] = 0;
    Object.assign(saved, { springFrontPct: 9, toeRearDeg: 0.12, diffPreloadNm: 30 });
    store.set("lc.garage.chassis.amg-gt3", JSON.stringify(saved));
    const loaded = loadChassisSetup("amg-gt3");
    check("V4 fields 0", v4Zero(loaded));
    check("the rest as saved", loaded.springFrontPct === 9 && loaded.toeRearDeg === 0.12 && loaded.diffPreloadNm === 30);
    // An older shape still (one bump / rebound dial for every damper)
    store.set("lc.garage.chassis.lc25", JSON.stringify({ bumpPct: 10, reboundPct: -5, frontWingClicks: 3 }));
    const older = loadChassisSetup("lc25");
    check("the oldest shape too", v4Zero(older) && older.fastBumpRearPct === 10 && older.reboundFrontPct === -5 && older.frontWingClicks === 3);
    // Saved and loaded with V4 values: the same key, nothing else stored
    saveChassisSetup("lc26", { ...DEFAULT_CHASSIS_SETUP, ...V4_SET } as ChassisSetup);
    const keys = [...store.keys()].sort();
    check("no new storage key", same(keys, ["lc.garage.chassis.amg-gt3", "lc.garage.chassis.lc25", "lc.garage.chassis.lc26"]), keys.join(","));
    const back = loadChassisSetup("lc26");
    check("V4 values saved and loaded", V4_CHASSIS_KEYS.every((k) => back[k] === V4_SET[k]));
  } finally {
    delete g.window;
  }
});

run("LC1- codes from before V4: decode with the V4 fields at 0, and encode the same", () => {
  LEGACY_CASES.forEach((c, i) => {
    const decoded = decodeSetupShareCode(LEGACY_CODES[i]);
    check(`${c.vehicle}: decodes`, decoded !== null && decoded.vehicle === c.vehicle);
    check(`${c.vehicle}: no V4 field in it`, decoded !== null && v4Zero(decoded.chassis) && !V4_CHASSIS_KEYS.some((k) => decoded.chassis && k in decoded.chassis));
    const applied = resolveSetupForCar(decoded!, c.vehicle, { coldPressurePsi: { fl: 25, fr: 25, rl: 25, rr: 25 }, camberDeg: { front: -2, rear: -1 } }, (t) => t, "medium", "balanced", {});
    check(`${c.vehicle}: applied with V4 at 0`, v4Zero(applied.chassis));
    const again = encodeSetupShareCode(buildSharedSetup(c as never));
    check(`${c.vehicle}: encodes to the very same code`, again === LEGACY_CODES[i], again);
  });
});

run("non-zero V4 fields round-trip through LC1- codes", () => {
  const built = buildSharedSetup({ vehicle: "lc-lmdh", chassis: { springRearPct: 6, ...V4_SET } });
  check("kept by buildSharedSetup", V4_CHASSIS_KEYS.every((k) => built.chassis?.[k] === V4_SET[k]) && built.chassis?.springRearPct === 6);
  const code = encodeSetupShareCode(built);
  const back = decodeSetupShareCode(code);
  check("decoded as encoded", back !== null && same(back, built));
  const applied = resolveSetupForCar(back!, "lc26", { coldPressurePsi: { fl: 25, fr: 25, rl: 25, rr: 25 }, camberDeg: { front: -2, rear: -1 } }, (t) => t, "medium", "balanced", {});
  check("applied to another car, kept", V4_CHASSIS_KEYS.every((k) => applied.chassis[k] === V4_SET[k]));
  // Only the ones that are not 0 are written
  const one = buildSharedSetup({ vehicle: "amg-gt3", chassis: { diffRampCoastDeg: -3 } });
  check("only non-zero V4 fields written", same(one.chassis ?? {}, { diffRampCoastDeg: -3 }));
  // Out of range or between steps in a code: clamped
  const wild = parseSharedSetup({ v: 1, vehicle: "lc26", chassis: { heaveInerterFrontPct: 500, damperKneeRearPct: -90, diffRampPowerDeg: 7.4, diffRampCoastDeg: -33 } });
  check("clamped in a code", wild?.chassis?.heaveInerterFrontPct === 100 && wild.chassis.damperKneeRearPct === -50 && wild.chassis.diffRampPowerDeg === 7 && wild.chassis.diffRampCoastDeg === -20, JSON.stringify(wild?.chassis));
  check("a NaN in a code refuses it, as before", parseSharedSetup({ v: 1, vehicle: "lc26", chassis: { heaveInerterRearPct: Number.NaN } }) === null);
});

run("clampChassisSetup: missing, NaN and out of range", () => {
  check("missing: 0", v4Zero(clampChassisSetup({ springFrontPct: 3 })));
  const bad = clampChassisSetup({ heaveInerterFrontPct: Number.NaN, heaveInerterRearPct: Infinity, damperKneeFrontPct: "20", damperKneeRearPct: null, diffRampPowerDeg: -Infinity, diffRampCoastDeg: undefined });
  check("NaN, infinite, strings, null: 0", v4Zero(bad));
  const far = clampChassisSetup({ heaveInerterFrontPct: -250, heaveInerterRearPct: 101, damperKneeFrontPct: -51, damperKneeRearPct: 400, diffRampPowerDeg: 21, diffRampCoastDeg: -20.4 });
  check("to the limits", far.heaveInerterFrontPct === -100 && far.heaveInerterRearPct === 100 && far.damperKneeFrontPct === -50 && far.damperKneeRearPct === 100 && far.diffRampPowerDeg === 20 && far.diffRampCoastDeg === -20, JSON.stringify(far));
  const steps = clampChassisSetup({ heaveInerterFrontPct: 12, damperKneeRearPct: 33, diffRampPowerDeg: 2.6 });
  check("to the steps", steps.heaveInerterFrontPct === 10 && steps.damperKneeRearPct === 35 && steps.diffRampPowerDeg === 3);
  check("not an object: the default", same(clampChassisSetup(null), DEFAULT_CHASSIS_SETUP) && same(clampChassisSetup("x"), DEFAULT_CHASSIS_SETUP));
});

run("the setup wire", () => {
  check("every field once, the type's order", SETUP_WIRE_FIELDS.length === 61 && new Set(SETUP_WIRE_FIELDS).size === 61 && same(SETUP_WIRE_FIELDS, Object.keys(DEFAULT_CHASSIS_SETUP)));
  check("260 bytes", SETUP_WIRE_BYTES === 260 && SETUP_WIRE_HEADER_BYTES === 16);
  // Pinned: a native reader must check the same number. Changing the field list means a new version
  check("field-order hash pinned", SETUP_WIRE_FIELDS_HASH === 0xdfae2231, SETUP_WIRE_FIELDS_HASH.toString(16));
  const buf = encodeChassisSetupWire({ ...DEFAULT_CHASSIS_SETUP, ...V4_SET, toeFrontDeg: 0.07, steerRatioDelta: -1.3 });
  const dv = new DataView(buf);
  check("header", dv.getUint32(0, true) === SETUP_WIRE_MAGIC && SETUP_WIRE_MAGIC === 0x3453434c && new TextDecoder().decode(new Uint8Array(buf, 0, 4)) === "LCS4" && dv.getUint16(4, true) === SETUP_WIRE_VERSION && dv.getUint16(6, true) === 61 && dv.getUint32(8, true) === SETUP_WIRE_FIELDS_HASH && dv.getUint32(12, true) === 0);
  const at = (k: keyof ChassisSetup) => dv.getFloat32(16 + SETUP_WIRE_FIELDS.indexOf(k as never) * 4, true);
  check("f32 per field, little-endian", at("heaveInerterRearPct") === -40 && at("diffRampCoastDeg") === -12 && at("toeFrontDeg") === Math.fround(0.07));
  const back = decodeChassisSetupWire(buf);
  check("round trip exact (f32 steps come back to the step)", back.toeFrontDeg === 0.07 && back.steerRatioDelta === -1.3 && V4_CHASSIS_KEYS.every((k) => back[k] === V4_SET[k]));
  // Every field at random points of its range: decode(encode(x)) === clamp(x)
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  let exact = 0;
  for (let n = 0; n < 500; n++) {
    const raw: Record<string, number> = {};
    for (const k of SETUP_WIRE_FIELDS) {
      const r = CHASSIS_LIMITS[k];
      raw[k] = r.min - 5 + rnd() * (r.max - r.min + 10);
    }
    if (same(decodeChassisSetupWire(encodeChassisSetupWire(raw)), clampChassisSetup(raw))) exact++;
  }
  check("500 random setups round-trip exactly", exact === 500, `${exact}/500`);
  check("a legacy setup on the wire: V4 at 0", v4Zero(decodeChassisSetupWire(encodeChassisSetupWire({ springFrontPct: 3 }))));
  const dirty = decodeChassisSetupWire(encodeChassisSetupWire({ heaveInerterFrontPct: Number.NaN, damperKneeRearPct: 900, diffRampPowerDeg: -1e9 }));
  check("NaN and out of range: clamped on the way in", dirty.heaveInerterFrontPct === 0 && dirty.damperKneeRearPct === 100 && dirty.diffRampPowerDeg === -20);
  // A NaN or out-of-range f32 written by someone else: clamped on the way out
  const forged = encodeChassisSetupWire(DEFAULT_CHASSIS_SETUP);
  const fdv = new DataView(forged);
  fdv.setFloat32(16 + SETUP_WIRE_FIELDS.indexOf("heaveInerterRearPct") * 4, Number.NaN, true);
  fdv.setFloat32(16 + SETUP_WIRE_FIELDS.indexOf("diffRampCoastDeg") * 4, 1e30, true);
  const fixed = decodeChassisSetupWire(forged);
  check("forged NaN / huge on the wire: clamped", fixed.heaveInerterRearPct === 0 && fixed.diffRampCoastDeg === 20);
  // Into a shared buffer at an offset, and out of a view
  const sab = new SharedArrayBuffer(1024);
  encodeChassisSetupWire(V4_SET, sab, 128);
  check("at an offset of a SharedArrayBuffer", V4_CHASSIS_KEYS.every((k) => decodeChassisSetupWire(sab, 128)[k] === V4_SET[k]) && V4_CHASSIS_KEYS.every((k) => decodeChassisSetupWire(new Uint8Array(sab, 128, SETUP_WIRE_BYTES))[k] === V4_SET[k]));
  const refuses = (mut: (d: DataView) => void, len = SETUP_WIRE_BYTES) => {
    const b = encodeChassisSetupWire(DEFAULT_CHASSIS_SETUP).slice(0, len);
    mut(new DataView(b));
    try {
      decodeChassisSetupWire(b);
      return false;
    } catch {
      return true;
    }
  };
  check("refuses another magic", refuses((d) => d.setUint32(0, 0x3353434c, true)));
  check("refuses another version", refuses((d) => d.setUint16(4, 2, true)));
  check("refuses another field count", refuses((d) => d.setUint16(6, 60, true)));
  check("refuses another field order", refuses((d) => d.setUint32(8, SETUP_WIRE_FIELDS_HASH ^ 1, true)));
  check("refuses a non-zero reserved word", refuses((d) => d.setUint32(12, 1, true)));
  check("refuses a short buffer", refuses(() => {}, SETUP_WIRE_BYTES - 4) && refuses(() => {}, 8));
  check("encode refuses a buffer too small", (() => {
    try {
      encodeChassisSetupWire(DEFAULT_CHASSIS_SETUP, new ArrayBuffer(100));
      return false;
    } catch {
      return true;
    }
  })());
});

run("the car setup sheets keep the V4 fields where they have the sliders", () => {
  type Key = (typeof V4_CHASSIS_KEYS)[number];
  const HEAVE: Key[] = ["heaveInerterFrontPct", "heaveInerterRearPct"];
  const KNEE: Key[] = ["damperKneeFrontPct", "damperKneeRearPct"];
  const RAMP: Key[] = ["diffRampPowerDeg", "diffRampCoastDeg"];
  // Third elements (F1, heave-equipped prototype), tunable dampers, mechanical LSD ramps (not F1's MFD dials, not FIA
  // GT3's homologated diff, not a kart's solid axle or a road car)
  const cases: [Parameters<typeof clampChassisToCarSheet>[0], Key[]][] = [
    ["lc26", [...HEAVE, ...KNEE]],
    ["f1-2007", [...HEAVE, ...KNEE]],
    ["lc-lmdh", [...HEAVE, ...KNEE, ...RAMP]],
    ["oreca-07", [...HEAVE, ...KNEE, ...RAMP]],
    ["amg-gt3", KNEE],
    ["bmw-m6-gt3", KNEE],
    ["porsche-911-rsr", [...KNEE, ...RAMP]],
    ["nissan-r32-jtcc", [...KNEE, ...RAMP]],
    ["ka100", []],
    ["liana", []],
    ["vw-scirocco-gtx", []],
  ];
  for (const [car, kept] of cases) {
    const out = clampChassisToCarSheet(car, { springFrontPct: 0, ...V4_SET });
    const wrong = V4_CHASSIS_KEYS.filter((k) => out[k] !== (kept.includes(k) ? V4_SET[k] : 0));
    check(`${car}: keeps ${kept.length ? kept.join(", ") : "none"}; the rest 0`, wrong.length === 0, wrong.map((k) => `${k}=${out[k]}`).join(" "));
    const back = decodeChassisSetupWire(encodeChassisSetupWire(out));
    check(`${car}: the clamped setup crosses the wire unchanged`, same(back, out));
  }
  // Out of range and between steps: to the slider's limit and step
  const far = clampChassisToCarSheet("lc-lmdh", { heaveInerterFrontPct: 140, heaveInerterRearPct: 12, damperKneeFrontPct: -80, damperKneeRearPct: 37, diffRampPowerDeg: 2.6, diffRampCoastDeg: -25 });
  check("lc-lmdh: to the slider limits and steps", far.heaveInerterFrontPct === 100 && far.heaveInerterRearPct === 10 && far.damperKneeFrontPct === -50 && far.damperKneeRearPct === 35 && far.diffRampPowerDeg === 3 && far.diffRampCoastDeg === -20, JSON.stringify(V4_CHASSIS_KEYS.map((k) => far[k])));
  // A setup from before V4: the sheet leaves the six at 0 and the rest as it was
  const legacy = clampChassisToCarSheet("lc26", { springFrontPct: 6 });
  check("lc26, a setup from before V4: V4 at 0", v4Zero(legacy) && legacy.springFrontPct === 6);
});

run("setup-wire.ts: no DOM, no three.js", () => {
  const code = readFileSync(path.join(here, "setup-wire.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  check("no DOM", !/\b(window|document|localStorage|HTMLElement)\b/.test(code));
  check("no three.js or React", !/from\s+["'](three|react)/.test(code));
});

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} setup wire checks passed.`);
process.exit(failures ? 1 : 0);
