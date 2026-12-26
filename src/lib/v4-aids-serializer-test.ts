/**
 * The V4 car envelope and driver-aids JSON (v4-aids-serializer.ts), headlessly:
 *
 *  1. Every car the V4 wire knows (36): the envelope parses, its config is `serializeCarConfigJson`'s byte for byte, its
 *     garage is lc-sim's `GarageTables` with finite values, the two built-in cars' as lc-sim has them.
 *  2. Every car on every assist preset: the driver-aids JSON parses, is version 1, all its numbers finite, its dials
 *     whole and in range, its steering the player's tuning resolved, its car tables the profile's.
 *  3. A car id resolves to the model its physics run on; an unknown id throws.
 *  4. The chassis setup V4's car gets in each mode (the garage's, a time trial's, a fixed trial's, a fixed race's).
 *  5. The cockpit dials as V4's live controls: every finite dial, the ERS mode only where V4 takes it, no bias on a car
 *     without one.
 *  6. A converted car's own physics: no model id with them, its own config, toe, diff, fuel, aids and brake share, and how
 *     its base's tyres are built, by the table lc-ai has.
 *
 * Run: npx tsx src/lib/v4-aids-serializer-test.ts
 */
import { readFileSync } from "node:fs";
import { CARS } from "./cars/car-registry";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "./settings/player-settings";
import { CHASSIS_LIMITS, DEFAULT_CHASSIS_SETUP } from "./sim/car-setup";
import { DEFAULT_DEVICE_ASSIST_TUNING, deviceAssistTuning, steeringAssistSettings, V4_KEYBOARD_SELF_STEER } from "./sim/steering-assist";
import { MOD_PHYSICS_FORMAT, modSimProfile } from "./mods/mod-physics";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { carConfigToJson, isModVehicleCode, modVehicleCodeOf, MOD_VEHICLE_CODES_FROM, VEHICLE_CODES, vehicleModelOfCode } from "./sim/transport/vehicle-codes";
import {
  aidsVehicle,
  DRIVER_AIDS_VERSION,
  effectiveChassisSetup,
  v4SetupMode,
  garageTables,
  serializeCarConfigEnvelopeJson,
  serializeDriverAidsJson,
  serializeLiveControlsJson,
  V4_TYRE_CONSTRUCTION,
  v4BrakeFrontShare,
  type DriverAidsJson,
  type GarageTablesJson,
} from "./v4-aids-serializer";
import { serializeCarConfigJson } from "./v4-session-adapter";
import type { AssistPreset, LiveTunerState, VehicleModelId } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

/** Every number in `v` finite (the path of the first that is not, or null) */
function nonFinite(v: unknown, at = "$"): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? null : at;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const bad = nonFinite(v[i], `${at}[${i}]`);
      if (bad) return bad;
    }
    return null;
  }
  if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const bad = nonFinite(x, `${at}.${k}`);
      if (bad) return bad;
    }
  }
  return null;
}

const ALL = Object.keys(VEHICLE_CODES) as VehicleModelId[];
const GARAGE_KEYS = ["wing_click_deg", "fuel_default_kg", "fuel_min_kg", "fuel_max_kg", "steer_ratio_base", "static_toe_deg", "cockpit_diff"];

// 1. The envelope
{
  const bad: string[] = [];
  for (const id of ALL) {
    try {
      const text = serializeCarConfigEnvelopeJson(id);
      const env = JSON.parse(text) as { config: unknown; garage: GarageTablesJson; carId: string };
      const cfg = serializeCarConfigJson(id);
      const g = env.garage;
      const ok =
        Object.keys(env).join() === "config,garage,carId" &&
        env.carId === id &&
        text.includes(cfg) &&
        JSON.stringify(env.config) === JSON.stringify(JSON.parse(cfg)) &&
        Object.keys(g).join() === GARAGE_KEYS.join() &&
        nonFinite(g) === null &&
        g.wing_click_deg.length === 2 &&
        g.static_toe_deg.length === 2 &&
        g.fuel_min_kg <= g.fuel_default_kg &&
        g.fuel_default_kg <= g.fuel_max_kg &&
        g.steer_ratio_base > 0 &&
        typeof g.cockpit_diff === "boolean";
      if (!ok) bad.push(id);
    } catch (err) {
      bad.push(`${id}: ${String(err)}`);
    }
  }
  check(`1. all ${ALL.length} cars: the envelope parses, its config byte for byte, its garage finite and whole, its carId the model`, ALL.length === 36 && bad.length === 0, bad.join(" | "));

  // lc-sim's built-in tables (crates/lc-sim/src/config/builtin.rs `BUILTIN_CARS`)
  const lc26 = garageTables("lc26");
  const amg = garageTables("amg-gt3");
  check(
    "1. lc26's garage is lc-sim's built-in one",
    JSON.stringify(lc26) === JSON.stringify({ wing_click_deg: [0.1, 0.14], fuel_default_kg: 40, fuel_min_kg: 5, fuel_max_kg: 110, steer_ratio_base: 11, static_toe_deg: [0, 0], cockpit_diff: true }),
    JSON.stringify(lc26)
  );
  check(
    "1. amg-gt3's garage is lc-sim's built-in one",
    JSON.stringify(amg) === JSON.stringify({ wing_click_deg: [0.4, 0.6], fuel_default_kg: 30, fuel_min_kg: 5, fuel_max_kg: 74, steer_ratio_base: 12.6, static_toe_deg: [0, 0], cockpit_diff: false }),
    JSON.stringify(amg)
  );
  const toed = ALL.filter((id) => VEHICLE_MODELS[id].simProfile?.staticToeDeg);
  check(
    "1. a profile's static toe reaches the garage (front, rear)",
    toed.every((id) => {
      const t = VEHICLE_MODELS[id].simProfile!.staticToeDeg!;
      const g = garageTables(id).static_toe_deg;
      return g[0] === t.front && g[1] === t.rear;
    }),
    toed.join()
  );
}

// 2. The driver aids
{
  const presets: AssistPreset[] = ["pro", "semi_pro", "assisted"];
  const levels = { tcLevel: 4, tc2Level: 7, tcSlipAngleLevel: 3, absLevel: 6 };
  const bad: string[] = [];
  for (const id of ALL)
    for (const preset of presets) {
      try {
        const j = JSON.parse(serializeDriverAidsJson(id, { ...DEFAULT_PLAYER_SETTINGS, assistPreset: preset }, levels, true, false)) as DriverAidsJson;
        const profile = VEHICLE_MODELS[id].simProfile!;
        const ok =
          j.version === DRIVER_AIDS_VERSION &&
          j.vehicle === id &&
          j.preset === preset &&
          j.auto_shift === true &&
          j.auto_clutch === false &&
          nonFinite(j) === null &&
          j.levels.tc === 4 &&
          j.levels.tc2 === 7 &&
          j.levels.tc_slip_angle === 3 &&
          j.levels.abs === 6 &&
          j.car.factory_tc === profile.assistDials.pro.tcLevel > 0 &&
          j.car.abs_allowed === (profile.absAllowed !== false) &&
          Array.isArray(j.car.electronics.tc_levels) &&
          Array.isArray(j.car.electronics.abs_levels) &&
          typeof j.car.assist_dials.semi_pro === "object" &&
          j.steering.rim_speed_deg_s === 900 &&
          j.steering.steer_ratio > 0;
        if (!ok) bad.push(`${id}/${preset}`);
      } catch (err) {
        bad.push(`${id}/${preset}: ${String(err)}`);
      }
    }
  check(`2. all ${ALL.length} cars on each preset: the driver aids parse, version ${DRIVER_AIDS_VERSION}, every number finite, the dials and car tables carried`, bad.length === 0, bad.slice(0, 5).join(" | "));

  const j = JSON.parse(serializeDriverAidsJson("amg-gt3", DEFAULT_PLAYER_SETTINGS, { tcLevel: 15.4, tc2Level: 0, tcSlipAngleLevel: -2, absLevel: Number.NaN }, false, true)) as DriverAidsJson;
  check("2. dials whole and in range: TC 0..12, TC2 1..12, a NaN at its lowest", j.levels.tc === 12 && j.levels.tc2 === 1 && j.levels.tc_slip_angle === 0 && j.levels.abs === 0, JSON.stringify(j.levels));

  const want = steeringAssistSettings(DEFAULT_PLAYER_SETTINGS.padTuning, DEFAULT_PLAYER_SETTINGS.keyboardTuning, true);
  check(
    "2. the steering assist is the player's tuning resolved, keys in snake_case",
    j.steering.controller.steering_rate === want.controller.steeringRate &&
      j.steering.controller.target_slip === want.controller.targetSlip &&
      j.steering.keyboard.rise_scale === want.keyboard.riseScale &&
      j.steering.keyboard.sensitivity === want.keyboard.sensitivity &&
      j.steering.gamepad_assist === DEFAULT_PLAYER_SETTINGS.gamepadAssist,
    JSON.stringify(j.steering.controller)
  );
  const quick = JSON.parse(
    serializeDriverAidsJson("amg-gt3", { ...DEFAULT_PLAYER_SETTINGS, gamepadAssist: false, padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, steeringRate: 2 } }, levels, true, true)
  ) as DriverAidsJson;
  check("2. a change of pad tuning and the pad assist off reach it", quick.steering.controller.steering_rate === 2 && quick.steering.gamepad_assist === false);

  // The keyboard's self-steer: unset, V4's own (0.7), sent resolved; a player's own as set; the pad's untouched
  const kbOf = (selfSteerStrength: number | undefined) =>
    (JSON.parse(serializeDriverAidsJson("amg-gt3", { ...DEFAULT_PLAYER_SETTINGS, keyboardTuning: { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, selfSteerStrength } }, levels, true, true)) as DriverAidsJson).steering;
  const unset = kbOf(undefined);
  const v4Own = deviceAssistTuning({ ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: V4_KEYBOARD_SELF_STEER }, "keyboard");
  const own = deviceAssistTuning({ ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: 0.3 }, "keyboard");
  const v3 = deviceAssistTuning(DEFAULT_DEVICE_ASSIST_TUNING, "keyboard");
  check(
    "2. an unset keyboard self-steer is V4's own 0.7, resolved; a set one (0.3) the player's; the pad's the slider default",
    DEFAULT_PLAYER_SETTINGS.keyboardTuning.selfSteerStrength === undefined &&
      unset.keyboard.self_steer_response === v4Own.selfSteerResponse &&
      unset.keyboard.target_slip === v4Own.targetSlip &&
      unset.keyboard.countersteer_response === v4Own.countersteerResponse &&
      v4Own.selfSteerResponse !== v3.selfSteerResponse &&
      kbOf(0.3).keyboard.self_steer_response === own.selfSteerResponse &&
      kbOf(0.5).keyboard.self_steer_response === v3.selfSteerResponse &&
      JSON.stringify(unset.controller) === JSON.stringify(kbOf(0.3).controller) &&
      unset.controller.self_steer_response === deviceAssistTuning(DEFAULT_DEVICE_ASSIST_TUNING, "controller").selfSteerResponse,
    JSON.stringify({ unset: unset.keyboard.self_steer_response, v4Own: v4Own.selfSteerResponse, v3: v3.selfSteerResponse })
  );
  const kb = ALL.filter((id) => VEHICLE_MODELS[id].simProfile?.keyboardSteer);
  check(
    "2. a car's own keyboard curve is carried (null where it has none)",
    ALL.every((id) => {
      const k = (JSON.parse(serializeDriverAidsJson(id, DEFAULT_PLAYER_SETTINGS, levels, true, true)) as DriverAidsJson).steering.keyboard_steer;
      return VEHICLE_MODELS[id].simProfile?.keyboardSteer ? k !== null && typeof k === "object" : k === null;
    }),
    `${kb.length} with a curve`
  );
}

// 4. The setup V4's car gets: the one the TS car runs
{
  const garage = { ...DEFAULT_CHASSIS_SETUP, fuelDeltaKg: 12, springFrontPct: 7 };
  const trial = effectiveChassisSetup("trial", garage);
  const trialFixed = effectiveChassisSetup("trial-fixed", garage);
  check("4. own: the garage's setup itself", effectiveChassisSetup("own", garage) === garage);
  check("4. a time trial: the garage's setup on the lowest fuel", trial.springFrontPct === 7 && trial.fuelDeltaKg === CHASSIS_LIMITS.fuelDeltaKg.min && garage.fuelDeltaKg === 12);
  check("4. a time trial that fixes the setup: the baseline on the lowest fuel", trialFixed.springFrontPct === DEFAULT_CHASSIS_SETUP.springFrontPct && trialFixed.fuelDeltaKg === CHASSIS_LIMITS.fuelDeltaKg.min);
  check("4. a fixed-setup race: the baseline", effectiveChassisSetup("race-fixed", garage) === DEFAULT_CHASSIS_SETUP);
  check(
    "4. the mode: a time trial first (fixed or not), then a fixed-setup race, else the garage's",
    v4SetupMode(true, false, true) === "trial" && v4SetupMode(true, true, true) === "trial-fixed" && v4SetupMode(false, true, true) === "race-fixed" && v4SetupMode(false, false, false) === "own"
  );
}

// 3. Car ids
{
  const ported = CARS.find((c) => c.physics !== c.id);
  check("3. a model id is its own model", aidsVehicle("lc-lmdh") === "lc-lmdh");
  check("3. a car id resolves to the model its physics run on", ported === undefined || aidsVehicle(ported.id) === ported.physics, ported ? `${ported.id} -> ${ported.physics}` : "no ported car listed");
  let threw = false;
  try {
    aidsVehicle("no-such-car" as VehicleModelId);
  } catch {
    threw = true;
  }
  check("3. an unknown id throws", threw);
}

// 5. Live controls (the cockpit dials)
{
  const st = { brakeBiasPct: 58.5, engineMap: 2, ersMode: "BAL", hasErs: true, tcLevel: 3, tc2Level: 6, tcSlipAngleLevel: 4, absLevel: 2 } as unknown as LiveTunerState;
  check(
    "5. the dials as V4's live controls",
    serializeLiveControlsJson(st) === JSON.stringify({ brakeBiasPct: 58.5, engineMap: 2, ersMode: "BAL", tcLevel: 3, tc2Level: 6, tcSlipAngleLevel: 4, absLevel: 2 }),
    serializeLiveControlsJson(st)
  );
  const noModes = JSON.parse(serializeLiveControlsJson({ ...st, hasErs: false })) as Record<string, unknown>;
  const odd = JSON.parse(serializeLiveControlsJson({ ...st, ersMode: "HOTLAP" })) as Record<string, unknown>;
  check("5. no ERS mode on a car without modes, nor one V4 does not know", !("ersMode" in noModes) && !("ersMode" in odd));
  const rear = JSON.parse(serializeLiveControlsJson({ ...st, brakeBiasPct: 0, absLevel: NaN })) as Record<string, unknown>;
  check("5. no bias on a car without one (0), no value that is not finite", !("brakeBiasPct" in rear) && !("absLevel" in rear) && rear.tcLevel === 3, JSON.stringify(rear));
  const dials = { diffEntry: 7, diffMid: 5, diffExit: 9 };
  const fixed = JSON.parse(serializeLiveControlsJson({ ...st, ...dials, hasCockpitDiff: false })) as Record<string, unknown>;
  check("5. no differential dials on a car without them in the cockpit", !("diffEntry" in fixed) && !("diffMid" in fixed) && !("diffExit" in fixed), JSON.stringify(fixed));
  const f1 = JSON.parse(serializeLiveControlsJson({ ...st, ...dials, hasCockpitDiff: true })) as Record<string, unknown>;
  check("5. the differential's entry, mid and exit dials on a car with them", f1.diffEntry === 7 && f1.diffMid === 5 && f1.diffExit === 9, JSON.stringify(f1));
  const badDiff = JSON.parse(serializeLiveControlsJson({ ...st, ...dials, diffMid: NaN, hasCockpitDiff: true })) as Record<string, unknown>;
  check("5. a differential dial that is not finite is left out", !("diffMid" in badDiff) && badDiff.diffEntry === 7, JSON.stringify(badDiff));
  // The migration and the motor's dials: only to a build that takes them (an older one refuses the whole call)
  const motor = { ...st, brakeMigrationPct: 4, motorDeployKw: 50, regenKw: 200, driveModes: ["Hybrid", "Race"], driveMode: 1 } as LiveTunerState;
  const fresh = (rev: number, t: LiveTunerState = motor) => JSON.parse(serializeLiveControlsJson(t, false, rev)) as Record<string, unknown>;
  const sent = fresh(7);
  check("5. brake migration, motor deployment, regeneration and drive mode on a build that takes them", sent.brakeMigrationPct === 4 && sent.motorDeployKw === 50 && sent.regenKw === 200 && sent.driveMode === 1, JSON.stringify(sent));
  const older = fresh(6);
  check("5. none of the four on an older build, every other dial as before", !["brakeMigrationPct", "motorDeployKw", "regenKw", "driveMode"].some((k) => k in older) && older.engineMap === 2 && older.ersMode === "BAL", JSON.stringify(older));
  const bare = fresh(7, { ...motor, motorDeployKw: null, regenKw: null, driveModes: [], driveMode: 0 } as LiveTunerState);
  check("5. a car without the motor's dials or drive modes sends none", !["motorDeployKw", "regenKw", "driveMode"].some((k) => k in bare) && bare.brakeMigrationPct === 4, JSON.stringify(bare));
}

// 6. A converted car: its own physics on a base
{
  const base = VEHICLE_MODELS["f12026-car"].simProfile!;
  const made = modSimProfile(
    base,
    { format: MOD_PHYSICS_FORMAT, profile: { steerRatio: 9.5, config: { chassis: { totalMassKg: 746 }, brakes: { front_bias: 0.61 } } } },
    "mod:pack/car"
  );
  if (!made.ok) throw new Error(made.errors.join("; "));
  const own: CarSimProfile = { ...made.profile, staticToeDeg: { front: 0.1, rear: -0.2 } };
  const e = JSON.parse(serializeCarConfigEnvelopeJson("f12026-car", own)) as Record<string, unknown> & { garage: GarageTablesJson };
  check("6. a converted car goes with no model id", !("carId" in e) && Object.keys(e).join() === "config,garage,fuel,tyreConstruction", Object.keys(e).join());
  check("6. ... on its own config, byte for byte", serializeCarConfigEnvelopeJson("f12026-car", own).startsWith(`{\n"config": ${carConfigToJson(own.config)},\n`) && own.config.chassis.totalMassKg === 746);
  const g = garageTables("f12026-car");
  check(
    "6. ... its own static toe, on its base's garage",
    JSON.stringify(e.garage) === JSON.stringify({ ...g, static_toe_deg: [0.1, -0.2] }) && nonFinite(e) === null,
    JSON.stringify(e.garage)
  );
  check("6. ... and how its base's tyres are built", e.tyreConstruction === "f1Slick");
  const gt = VEHICLE_MODELS["amg-gt3"].simProfile!;
  const onGt = JSON.parse(serializeCarConfigEnvelopeJson("amg-gt3", gt)) as { fuel: Record<string, unknown>; tyreConstruction?: string };
  check("6. on a GT3's radial slicks none is named; its fuel flow is its profile's", onGt.tyreConstruction === undefined && onGt.fuel.fuelFlowKgS === gt.fuelFlowKgS && gt.fuelFlowKgS !== undefined, JSON.stringify(onGt.fuel));
  check("6. the brake share is its own, not what V4 brakes its base with", v4BrakeFrontShare("f12026-car", own) === 0.61 && v4BrakeFrontShare("f12026-car") === 0.565);
  const aids = JSON.parse(serializeDriverAidsJson("f12026-car", DEFAULT_PLAYER_SETTINGS, { tcLevel: 1, tc2Level: 1, tcSlipAngleLevel: 0, absLevel: 0 }, true, true, null, own)) as DriverAidsJson;
  check("6. the driver layer steers its own ratio", aids.steering.steer_ratio === 9.5 && aids.vehicle === "f12026-car", String(aids.steering.steer_ratio));
  const [codeA, codeB] = [modVehicleCodeOf(own), modVehicleCodeOf(made.profile)];
  check("6. its code is its own: not another car's on the same base, the same each time", codeA !== codeB && modVehicleCodeOf(own) === codeA && modVehicleCodeOf(made.profile) === codeB, `${codeA} ${codeB}`);
  check(
    "6. ... names no model, clear of the models' table, and a u32 the sim's wire holds",
    [codeA, codeB].every((c) => isModVehicleCode(c) && vehicleModelOfCode(c) === null && c <= 0xffff_ffff) && Object.values(VEHICLE_CODES).every((c) => !isModVehicleCode(c)) && MOD_VEHICLE_CODES_FROM > 1e6,
    `${codeA} ${codeB}`
  );

  // lc-ai's `tyre_construction`: the arms of its match, by name
  const rust = readFileSync(new URL("../../crates/lc-ai/src/v4_calibration.rs", import.meta.url), "utf8");
  const arms = /pub fn tyre_construction\(car_id[\s\S]*?\n\}/.exec(rust)?.[0] ?? "";
  const theirs = Object.fromEntries(
    [...arms.matchAll(/((?:"[\w-]+"(?: \| )?)+) => TyreConstruction::(\w+)/g)].flatMap(([, ids, kind]) => [...ids.matchAll(/"([\w-]+)"/g)].map(([, id]) => [id, kind[0].toLowerCase() + kind.slice(1)]))
  );
  const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  check("6. the table of how tyres are built is lc-ai's", Object.keys(theirs).length > 10 && sorted(theirs) === sorted(V4_TYRE_CONSTRUCTION), sorted(theirs));
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 aids serializer checks passed.`);
process.exit(failures ? 1 : 0);
