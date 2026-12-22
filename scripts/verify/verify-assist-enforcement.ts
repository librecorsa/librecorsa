/**
 * Verifies assist enforcement across presets, factory ceilings, saved player aids, shared setup resolution,
 * legacy LC26 live tuner clamping, and effective lap assist classification:
 *   npx tsx scripts/verify/verify-assist-enforcement.ts
 */
import assert from "node:assert/strict";
import { createFlatTestTrack } from "../lib/flat-track";
import { VEHICLE_MODEL_IDS, type VehicleModelId } from "../../src/types/f1";
import { VEHICLE_MODELS } from "../../src/lib/cars/vehicle-models";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { presetAidLevels } from "../../src/lib/sim/race-aids";
import { clampAidsForPreset, effectiveLapAssists, factoryProAids } from "../../src/lib/sim/effective-assists";
import { loadAidLevels, parseSavedAids, PlayerAidLevels, saveAidLevels } from "../../src/lib/sim/player-aids";
import { buildSharedSetup, resolveSetupForCar } from "../../src/lib/sim/setup-share";
import { clampTyreSetup } from "../../src/lib/sim/tyre-setup";
import { TC_SCALE } from "../../src/lib/sim/tc-levels";
import { ABS_SCALE } from "../../src/lib/sim/abs-levels";

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${(err as Error).message}`);
  }
}

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
};

const flat = createFlatTestTrack(30_000, 3000);

console.log("== Factory Pro aids parity across all vehicles");
check("factoryProAids matches presetAidLevels(v, 'pro') and sim startup dials for every vehicle", () => {
  for (const id of VEHICLE_MODEL_IDS) {
    const factory = factoryProAids(id);
    const raceAids = presetAidLevels(id, "pro");
    assert.ok(raceAids, `${id}: presetAidLevels returned null`);
    assert.equal(factory.tcLevel, raceAids.tc, `${id}: tcLevel matches race-aids`);
    assert.equal(factory.absLevel, raceAids.abs, `${id}: absLevel matches race-aids`);
    assert.equal(factory.tc, raceAids.tc > 0, `${id}: tc boolean matches`);
    assert.equal(factory.abs, raceAids.abs > 0, `${id}: abs boolean matches`);

    const sim = VEHICLE_MODELS[id].createSim(flat, null);
    sim.assistPreset = "pro";
    const tuner = sim.getLiveTunerState?.() ?? sim.telemetry.liveTuner;
    assert.ok(tuner, `${id}: tuner state present`);
    assert.equal(tuner.tcLevel, factory.tcLevel, `${id}: sim pro tcLevel matches`);
    assert.equal(tuner.absLevel, factory.absLevel, `${id}: sim pro absLevel matches`);
  }
});

check("factory TC and ABS classification matches real-car regulations", () => {
  const withTc = new Set<VehicleModelId>(["amg-gt3", "bmw-m6-gt3", "lc-gt3", "mx5-gt4", "aston-vantage-gte", "porsche-911-rsr", "ferrari-488-gte", "nissan-gtr-gt1", "lc-lmdh", "mtr-496r", "ligier-jsp4", "audi-r8-hit", "oreca-07", "vanwall-680", "f1-2007", "lamborghini-diablo-se30-jota"]);
  const withAbs = new Set<VehicleModelId>(["amg-gt3", "bmw-m6-gt3", "lc-gt3", "mx5-gt4", "mx5-cup", "audi-r8-hit", "liana", "nissan-r33-jgtc"]);
  for (const id of VEHICLE_MODEL_IDS) {
    const f = factoryProAids(id);
    assert.equal(f.tc, withTc.has(id), `${id}: factory TC should be ${withTc.has(id)}`);
    assert.equal(f.abs, withAbs.has(id), `${id}: factory ABS should be ${withAbs.has(id)}`);
  }
});

console.log("\n== clampAidsForPreset");
check("locks non-factory TC and ABS to 0 on pro while keeping factory aids adjustable", () => {
  for (const id of ["lc26", "lc25", "f12026-car", "zonda-c12r", "bmw-m1-procar", "porsche-934-rsr", "vw-scirocco-gtx", "ka100", "copa-montana", "euronascar", "cat04", "mclaren-mp4-13", "fr35-2014", "legends-car"] as const) {
    const c = clampAidsForPreset(id, "pro", { tcLevel: 8, absLevel: 9, brakeBiasPct: 55.5 });
    assert.equal(c.tcLevel, 0, `${id}: pro locks TC to 0`);
    assert.equal(c.absLevel, 0, `${id}: pro locks ABS to 0`);
    assert.equal(c.brakeBiasPct, 55.5, `${id}: non-aid dials preserved`);
  }

  // Factory TC only (LMDh, 496R, JS P4, Oreca 07, Vanwall 680, 911 RSR, 488 GTE, GT-R GT1, F1 2007, Diablo SE30 Jota): TC adjustable, ABS locked to 0
  for (const id of ["lc-lmdh", "mtr-496r", "ligier-jsp4", "oreca-07", "vanwall-680", "porsche-911-rsr", "ferrari-488-gte", "nissan-gtr-gt1", "f1-2007", "lamborghini-diablo-se30-jota"] as const) {
    const c = clampAidsForPreset(id, "pro", { tcLevel: 7, absLevel: 6 });
    assert.equal(c.tcLevel, 7, `${id}: pro keeps factory TC adjustable`);
    assert.equal(c.absLevel, 0, `${id}: pro locks ABS to 0`);
  }

  // Factory ABS only (Liana, R33 JGTC, MX-5 Cup): ABS adjustable, TC locked to 0
  for (const id of ["liana", "nissan-r33-jgtc", "mx5-cup"] as const) {
    const c = clampAidsForPreset(id, "pro", { tcLevel: 7, absLevel: 5 });
    assert.equal(c.tcLevel, 0, `${id}: pro locks TC to 0`);
    assert.equal(c.absLevel, 5, `${id}: pro keeps factory ABS adjustable`);
  }

  // Factory TC + ABS (GT3s, MX-5 GT4, R8 Hypercar): both adjustable
  for (const id of ["amg-gt3", "bmw-m6-gt3", "mx5-gt4", "audi-r8-hit"] as const) {
    const c = clampAidsForPreset(id, "pro", { tcLevel: 6, absLevel: 5 });
    assert.equal(c.tcLevel, 6, `${id}: pro keeps factory TC adjustable`);
    assert.equal(c.absLevel, 5, `${id}: pro keeps factory ABS adjustable`);
  }
});

check("leaves absent keys untouched, never mutates input, and preserves semi_pro / assisted + absAllowed rules", () => {
  const input = { brakeBiasPct: 56.5 };
  const out = clampAidsForPreset("lc26", "pro", input);
  assert.deepEqual(out, { brakeBiasPct: 56.5 });
  assert.equal("tcLevel" in out, false);
  assert.equal("absLevel" in out, false);

  const raw = { tcLevel: 5, absLevel: 4 };
  const proClamped = clampAidsForPreset("lc26", "pro", raw);
  assert.deepEqual(raw, { tcLevel: 5, absLevel: 4 }, "does not mutate caller patch");
  assert.deepEqual(proClamped, { tcLevel: 0, absLevel: 0 });

  assert.deepEqual(clampAidsForPreset("lc26", "semi_pro", { tcLevel: 5, absLevel: 4 }), { tcLevel: 5, absLevel: 4 });
  assert.deepEqual(clampAidsForPreset("lc26", "assisted", { tcLevel: 8, absLevel: 9 }), { tcLevel: 8, absLevel: 9 });
  assert.deepEqual(
    clampAidsForPreset("lc26", "semi_pro", { tcLevel: 5, absLevel: 4 }, { absAllowed: false }),
    { tcLevel: 5, absLevel: 0 },
    "absAllowed=false blocks ABS on semi_pro",
  );
  assert.deepEqual(
    clampAidsForPreset("lc26", "assisted", { tcLevel: 5, absLevel: 4 }, { absAllowed: false }),
    { tcLevel: 5, absLevel: 4 },
    "absAllowed=false still allows ABS on assisted",
  );
});

console.log("\n== Legacy F1Physics2026 (LC26) setLiveTuner enforcement");
check("F1Physics2026 clamps TC and ABS to 0 on pro while allowing them on semi_pro and assisted", () => {
  const sim = new F1Physics2026(flat);
  sim.assistPreset = "pro";
  sim.setLiveTuner({ tcLevel: 9, absLevel: 8, brakeBiasPct: 54.5 });
  assert.equal(sim.getLiveTunerState().tcLevel, 0);
  assert.equal(sim.getLiveTunerState().absLevel, 0);
  assert.equal(sim.getLiveTunerState().brakeBiasPct, 54.5);

  sim.assistPreset = "semi_pro";
  sim.setLiveTuner({ tcLevel: 6, absLevel: 4 });
  assert.equal(sim.getLiveTunerState().tcLevel, 6);
  assert.equal(sim.getLiveTunerState().absLevel, 4);

  sim.assistPreset = "assisted";
  sim.setLiveTuner({ tcLevel: 10, absLevel: 9 });
  assert.equal(sim.getLiveTunerState().tcLevel, 10);
  assert.equal(sim.getLiveTunerState().absLevel, 9);
});

console.log("\n== Direct F12026CarSim setLiveTuner enforcement");
check("F12026CarSim locks non-factory TC/ABS on pro while allowing factory aids and semi_pro/assisted", () => {
  const lc26 = VEHICLE_MODELS.lc26.createSim(flat, null);
  lc26.assistPreset = "pro";
  lc26.setLiveTuner?.({ tcLevel: 8, absLevel: 7 });
  assert.equal(lc26.getLiveTunerState?.().tcLevel, 0);
  assert.equal(lc26.getLiveTunerState?.().absLevel, 0);
  lc26.assistPreset = "semi_pro";
  lc26.setLiveTuner?.({ tcLevel: 4, absLevel: 5 });
  assert.equal(lc26.getLiveTunerState?.().tcLevel, 4);
  assert.equal(lc26.getLiveTunerState?.().absLevel, 5);

  const f107 = VEHICLE_MODELS["f1-2007"].createSim(flat, null);
  f107.assistPreset = "pro";
  f107.setLiveTuner?.({ tcLevel: 2, absLevel: 6 });
  assert.equal(f107.getLiveTunerState?.().tcLevel, 2);
  assert.equal(f107.getLiveTunerState?.().absLevel, 0);

  const gt3 = VEHICLE_MODELS["amg-gt3"].createSim(flat, null);
  gt3.assistPreset = "pro";
  gt3.setLiveTuner?.({ tcLevel: 5, absLevel: 4 });
  assert.equal(gt3.getLiveTunerState?.().tcLevel, 5);
  assert.equal(gt3.getLiveTunerState?.().absLevel, 4);
});

console.log("\n== PlayerAidLevels sanitization of polluted localStorage");
check("sanitizes pre-existing polluted pro entries in localStorage on load, save, and onCar/onPreset", () => {
  store.clear();
  // Simulate pre-existing browser localStorage polluted with TC=12, ABS=12 under pro
  store.set(
    "lc.garage.aids.lc26",
    JSON.stringify({ tcScale: TC_SCALE, absScale: ABS_SCALE, presets: { pro: { tcLevel: 12, absLevel: 12 }, semi_pro: { tcLevel: 6, absLevel: 5 } } }),
  );
  const parsed = parseSavedAids("lc26", JSON.parse(store.get("lc.garage.aids.lc26")!));
  assert.equal(parsed?.presets.pro?.tcLevel, 0);
  assert.equal(parsed?.presets.pro?.absLevel, 0);
  assert.equal(parsed?.presets.semi_pro?.tcLevel, 6);
  assert.equal(parsed?.presets.semi_pro?.absLevel, 5);

  const loaded = loadAidLevels("lc26", "pro");
  assert.equal(loaded?.tcLevel, 0);
  assert.equal(loaded?.absLevel, 0);

  // Applying polluted saved aids onto a fresh rigid-body LC26 on pro keeps both at 0
  const lc26 = VEHICLE_MODELS.lc26.createSim(flat, null);
  lc26.assistPreset = "pro";
  const aids = new PlayerAidLevels();
  aids.onCar(lc26, "lc26");
  assert.equal(lc26.getLiveTunerState?.().tcLevel, 0);
  assert.equal(lc26.getLiveTunerState?.().absLevel, 0);

  // saveAidLevels also refuses to persist non-factory pro aids
  saveAidLevels("lc26", "pro", { tcLevel: 11, absLevel: 10 });
  assert.deepEqual(loadAidLevels("lc26", "pro"), { tcLevel: 0, absLevel: 0 });

  // LMDh keeps saved pro TC, sanitizes polluted pro ABS to 0
  store.set(
    "lc.garage.aids.lc-lmdh",
    JSON.stringify({ tcScale: TC_SCALE, absScale: ABS_SCALE, presets: { pro: { tcLevel: 6, absLevel: 12 } } }),
  );
  const lmdh = VEHICLE_MODELS["lc-lmdh"].createSim(flat, null);
  lmdh.assistPreset = "pro";
  const lmdhAids = new PlayerAidLevels();
  lmdhAids.onCar(lmdh, "lc-lmdh");
  assert.equal(lmdh.getLiveTunerState?.().tcLevel, 6);
  assert.equal(lmdh.getLiveTunerState?.().absLevel, 0);

  // R33 JGTC sanitizes polluted pro TC to 0, keeps saved pro ABS
  store.set(
    "lc.garage.aids.nissan-r33-jgtc",
    JSON.stringify({ tcScale: TC_SCALE, absScale: ABS_SCALE, presets: { pro: { tcLevel: 10, absLevel: 5 } } }),
  );
  const r33 = VEHICLE_MODELS["nissan-r33-jgtc"].createSim(flat, null);
  r33.assistPreset = "pro";
  const r33Aids = new PlayerAidLevels();
  r33Aids.onCar(r33, "nissan-r33-jgtc");
  assert.equal(r33.getLiveTunerState?.().tcLevel, 0);
  assert.equal(r33.getLiveTunerState?.().absLevel, 5);

  // AMG GT3 keeps both saved pro TC and ABS
  store.set(
    "lc.garage.aids.amg-gt3",
    JSON.stringify({ tcScale: TC_SCALE, absScale: ABS_SCALE, presets: { pro: { tcLevel: 5, absLevel: 4 } } }),
  );
  const amg = VEHICLE_MODELS["amg-gt3"].createSim(flat, null);
  amg.assistPreset = "pro";
  const amgAids = new PlayerAidLevels();
  amgAids.onCar(amg, "amg-gt3");
  assert.equal(amg.getLiveTunerState?.().tcLevel, 5);
  assert.equal(amg.getLiveTunerState?.().absLevel, 4);
});

console.log("\n== resolveSetupForCar assist clamping");
check("clamps shared setup TC/ABS when assistPreset is provided while preserving backwards compatibility", () => {
  const semiProF1Setup = buildSharedSetup({
    vehicle: "lc26",
    tuner: { tcLevel: 5, absLevel: 6, brakeBiasPct: 54.5 },
  });
  const tyre = { coldPressurePsi: { fl: 22, fr: 22, rl: 20, rr: 20 }, camberDeg: { front: -3.0, rear: -1.8 } };

  // With assistPreset="pro", TC and ABS are locked to 0 on lc26 while brake bias applies
  const onPro = resolveSetupForCar(
    semiProF1Setup,
    "lc26",
    tyre,
    (t) => clampTyreSetup("lc26", t),
    "soft",
    "balanced",
    { tcLevel: 0, absLevel: 0, brakeBiasPct: 56 },
    0,
    "pro",
  );
  assert.equal(onPro.tuner.tcLevel, 0);
  assert.equal(onPro.tuner.absLevel, 0);
  assert.equal(onPro.tuner.brakeBiasPct, 54.5);

  // With assistPreset="semi_pro" or omitted, TC and ABS from setup are preserved
  const onSemi = resolveSetupForCar(
    semiProF1Setup,
    "lc26",
    tyre,
    (t) => clampTyreSetup("lc26", t),
    "soft",
    "balanced",
    { tcLevel: 3, absLevel: 3, brakeBiasPct: 56 },
    0,
    "semi_pro",
  );
  assert.equal(onSemi.tuner.tcLevel, 5);
  assert.equal(onSemi.tuner.absLevel, 6);

  const legacyCall = resolveSetupForCar(
    semiProF1Setup,
    "lc26",
    tyre,
    (t) => clampTyreSetup("lc26", t),
    "soft",
    "balanced",
    { tcLevel: 3, absLevel: 3, brakeBiasPct: 56 },
  );
  assert.equal(legacyCall.tuner.tcLevel, 5);
  assert.equal(legacyCall.tuner.absLevel, 6);

  // On LMDh under pro: TC kept, ABS clamped to 0
  const lmdhSetup = buildSharedSetup({ vehicle: "lc-lmdh", tuner: { tcLevel: 6, absLevel: 4, brakeBiasPct: 55 } });
  const lmdhTyre = { coldPressurePsi: { fl: 25, fr: 25, rl: 25, rr: 25 }, camberDeg: { front: -2.0, rear: -1.5 } };
  const lmdhPro = resolveSetupForCar(
    lmdhSetup,
    "lc-lmdh",
    lmdhTyre,
    (t) => clampTyreSetup("lc-lmdh", t),
    "soft",
    "balanced",
    { tcLevel: 4, absLevel: 0, brakeBiasPct: 56 },
    0,
    "pro",
  );
  assert.equal(lmdhPro.tuner.tcLevel, 6);
  assert.equal(lmdhPro.tuner.absLevel, 0);

  // On AMG GT3 under pro: both factory TC and ABS kept
  const gt3Setup = buildSharedSetup({ vehicle: "amg-gt3", tuner: { tcLevel: 6, absLevel: 5, brakeBiasPct: 68 } });
  const gt3Tyre = { coldPressurePsi: { fl: 26, fr: 26, rl: 26, rr: 26 }, camberDeg: { front: -3.2, rear: -2.4 } };
  const gt3Pro = resolveSetupForCar(
    gt3Setup,
    "amg-gt3",
    gt3Tyre,
    (t) => clampTyreSetup("amg-gt3", t),
    "soft",
    "balanced",
    { tcLevel: 3, absLevel: 3, brakeBiasPct: 66 },
    0,
    "pro",
  );
  assert.equal(gt3Pro.tuner.tcLevel, 6);
  assert.equal(gt3Pro.tuner.absLevel, 5);
});

console.log("\n== effectiveLapAssists");
const baseFrame = {
  preset: "pro" as const,
  vehicle: "lc26" as VehicleModelId,
  tcLevel: 0,
  absLevel: 0,
  kbBrakeAssistActive: false,
  kbExitAssistActive: false,
  touchAutoBrake: false,
  touchAutoThrottle: false,
};

check("keeps genuine pro laps on pro, including factory TC/ABS cars", () => {
  assert.equal(effectiveLapAssists(baseFrame), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "amg-gt3", tcLevel: 7, absLevel: 5 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "bmw-m6-gt3", tcLevel: 4, absLevel: 3 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "lc-lmdh", tcLevel: 8, absLevel: 0 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "mtr-496r", tcLevel: 5, absLevel: 0 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "f1-2007", tcLevel: 6, absLevel: 0 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "liana", tcLevel: 0, absLevel: 10 }), "pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "nissan-r33-jgtc", tcLevel: 0, absLevel: 4 }), "pro");
});

check("promotes pro to semi_pro on non-factory dial overrides or keyboard pedal assist", () => {
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "lc26", tcLevel: 1 }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "lc26", absLevel: 1 }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "lc-lmdh", tcLevel: 4, absLevel: 2 }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, vehicle: "nissan-r33-jgtc", tcLevel: 1, absLevel: 2 }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, kbBrakeAssistActive: true }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, kbExitAssistActive: true }), "semi_pro");
});

check("promotes any preset to assisted when touch autoBrake or autoThrottle is active", () => {
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "pro", touchAutoBrake: true }), "assisted");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "pro", touchAutoThrottle: true }), "assisted");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "semi_pro", touchAutoBrake: true }), "assisted");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "semi_pro", touchAutoThrottle: true }), "assisted");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "assisted", touchAutoBrake: true }), "assisted");
});

check("is strictly monotonic and never lowers a player's chosen preset", () => {
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "semi_pro", tcLevel: 0, absLevel: 0 }), "semi_pro");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "assisted", tcLevel: 0, absLevel: 0 }), "assisted");
  assert.equal(effectiveLapAssists({ ...baseFrame, preset: "assisted", vehicle: "lc26", tcLevel: 0, absLevel: 0 }), "assisted");
});

console.log(`\n${passed} checks passed${failures.length ? `, ${failures.length} failed` : ""}`);
if (failures.length) process.exit(1);
