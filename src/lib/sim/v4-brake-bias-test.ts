/**
 * The player's brake bias and cold pressures on V4 are V4's own until they change them (v4-brake-bias.ts), headlessly,
 * over every car:
 *
 *  1. The table of V4's front shares is the Rust one's.
 *  2. An untouched car shows V4's bias, sends V4 none, and has it inside its garage's range, on a click.
 *  3. A bias dialled in the cockpit is sent; dialled back it is V4's own again.
 *  4. Saved setups, share codes and MPS slots: the game's own bias counts as never dialled, a changed one is kept and
 *     held to the car's range, and one saved on V4 is read as it stands.
 *  5. The game's own physics: its cars, sheets and saved setups are as they were.
 *  6. The simulation worker's car takes V4's bias as the page's does.
 *  7. The cold pressures V4 gets are the tyres' own, not the sheet's rounding of them.
 *
 * Run: npx tsx src/lib/sim/v4-brake-bias-test.ts   (needs the dev circuit: npm run fetch-dev-content)
 */
import { readFileSync } from "node:fs";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "@/lib/track-data";
import { serializeLiveControlsJson, v4BrakeFrontShare } from "@/lib/v4-aids-serializer";
import { newV4SessionState } from "@/lib/v4-session-inputs";
import type { LiveTunerState, VehicleModelId } from "@/types/f1";
import { missingCircuitFile } from "../../../scripts/lib/hosted-files";
import { TYRE_SETUP_LIMITS } from "@/lib/sim/tyre-setup";
import { defaultColdPressurePsi } from "./f12026-car/VehiclePhysics";
import { compoundData, compoundForSlot } from "./f12026-car/F12026CarConfig";
import { captureLiveTunerPreset, DEFAULT_LIVE_TUNER_PRESETS, resolveLiveTunerPresetPatch, sanitizeLiveTunerPresets, type LiveTunerPreset } from "./live-tuner-presets";
import { createSimHost, loopbackTransport } from "./runtime/sim-host";
import { SIM_TICK_S } from "./runtime/sim-protocol";
import { buildSharedSetup, decodeSetupShareCode, encodeSetupShareCode, garageTunerFrom, resolveSetupForCar } from "./setup-share";
import { clampSetupToSheet, savedTuner, setupSheet } from "./setup-sheet";
import type { SimulatorCar } from "./simulator-car";
import { biasPct, V4_BRAKE_FRONT_SHARE } from "./v4-brake-bias";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const none = (name: string, bad: string[]) => check(name, bad.length === 0, bad.join("; "));

const trackId = "rwanda_official_short";
const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here (npm run fetch-dev-content)`);
  process.exit(0);
}
setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);

const ALL = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
/** The kart brakes its rear axle alone on V4 as well */
const DIALLED = ALL.filter((id) => v4BrakeFrontShare(id) >= 0.05);
const configOf = (id: VehicleModelId) => VEHICLE_MODELS[id].simProfile!.config;
/** The player's car as drive-session.ts makes it */
const make = (id: VehicleModelId, onV4 = true): SimulatorCar => {
  const car = VEHICLE_MODELS[id].createSim(track, null);
  if (onV4) car.useV4Brakes?.(v4BrakeFrontShare(id));
  car.assistPreset = "semi_pro";
  car.resetToStartGrid(false);
  car.setTyreSetup(car.getTyreSetup());
  return car;
};
const dials = (car: SimulatorCar): LiveTunerState => car.getLiveTunerState!();
const sentBias = (st: LiveTunerState, sent = false) => (JSON.parse(serializeLiveControlsJson(st, sent)) as { brakeBiasPct?: number }).brakeBiasPct;
/** The bias V4's car has in its race mode, as a dial shows it */
const v4Pct = (id: VehicleModelId) => biasPct(v4BrakeFrontShare(id) + configOf(id).brakes.ebbStep * configOf(id).performanceModes.RAC.ebbOffset);
const gamePct = (id: VehicleModelId) => biasPct(configOf(id).brakes.front_bias + configOf(id).brakes.ebbStep * configOf(id).performanceModes.RAC.ebbOffset);
const row = (id: VehicleModelId, car: SimulatorCar, onV4: boolean) =>
  setupSheet(id, TYRE_SETUP_LIMITS[id], car.getTyreSetup(), "semi_pro", onV4).flatMap((g) => g.params).find((p) => p.id === "brakeBiasPct");
const same = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-6;

// 1. The Rust table it goes by
{
  const rust = readFileSync("crates/lc-ai/src/v4_calibration.rs", "utf8");
  const table = /pub fn brake_front_share\([\s\S]*?\n}/.exec(rust)?.[0] ?? "";
  const rows = Object.fromEntries([...table.matchAll(/"([\w-]+)" => Some\(([\d.]+)\)/g)].map((m) => [m[1]!, Number(m[2])]));
  // Set on feat/v4-rev7 (957cef390), which this branch's crates may not have yet
  if (!("f12026-car" in rows)) {
    console.log("  SKIP  f12026-car: these crates don't have its front share yet");
    rows["f12026-car"] = 0.565;
  }
  const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  check("1. V4's front shares are the Rust table's", sorted(rows) === sorted(V4_BRAKE_FRONT_SHARE), JSON.stringify(rows));
}

// 2. Untouched
{
  const shown: string[] = [];
  const sent: string[] = [];
  const range: string[] = [];
  for (const id of ALL) {
    const car = make(id);
    const st = dials(car);
    if (id !== "ka100" && (!same(st.brakeBiasPct, v4Pct(id)) || !same(car.telemetry.liveTuner?.brakeBiasPct, v4Pct(id)))) shown.push(`${id} ${st.brakeBiasPct} for ${v4Pct(id)}`);
    if (st.v4Bias?.dialled !== false || sentBias(st) !== undefined) sent.push(`${id} ${sentBias(st)}`);
    const q = row(id, car, true);
    if (q) {
      const clicks = (v4Pct(id) - q.min) / q.step;
      if (!same(q.base, v4Pct(id)) || q.min > q.base || q.max < q.base || Math.abs(clicks - Math.round(clicks)) > 1e-6) range.push(`${id} ${q.base} in ${q.min}..${q.max} by ${q.step}`);
    }
  }
  none(`2. the dial shows V4's own bias (${ALL.length} cars)`, shown);
  none("2. and V4 is sent none", sent);
  none("2. V4's own bias is in the garage's range, on a click", range);
  const zonda = row("zonda-c12r", make("zonda-c12r"), true);
  check("2. the Zonda, which V4 brakes on both axles, has the row", zonda !== undefined && zonda.base === 67.3);
}

// 3. Dialled in the cockpit
{
  const bad: string[] = [];
  for (const id of DIALLED) {
    const car = make(id);
    const own = dials(car).brakeBiasPct;
    car.setLiveTuner!({ brakeBiasPct: own + 0.5 });
    const turned = dials(car);
    if (!same(turned.brakeBiasPct, biasPct((own + 0.5) / 100)) || !turned.v4Bias?.dialled || !same(sentBias(turned, true), turned.brakeBiasPct)) bad.push(`${id} dialled ${turned.brakeBiasPct}, sent ${sentBias(turned, true)}`);
    car.setLiveTuner!({ brakeBiasPct: own });
    const back = dials(car);
    const share = v4BrakeFrontShare(id) + configOf(id).brakes.ebbStep * configOf(id).performanceModes.RAC.ebbOffset;
    if (back.v4Bias?.dialled || sentBias(back) !== undefined || Math.abs((sentBias(back, true) ?? 0) / 100 - share) > 1e-12) bad.push(`${id} back to ${back.brakeBiasPct}, sent ${sentBias(back, true)}`);
  }
  none(`3. a dialled bias is sent, and dialled back V4 has its own again (${DIALLED.length} cars)`, bad);

  const f1 = make("f12026-car");
  f1.setLiveTuner!({ ersMode: "PSH" });
  const push = dials(f1);
  check("3. the 2026 car's own bias follows its mode, still undialled", push.brakeBiasPct === 56.5 && !push.v4Bias?.dialled && sentBias(push) === undefined, `${push.brakeBiasPct}`);
  f1.setLiveTuner!({ brakeBiasPct: 58.5 });
  f1.setLiveTuner!({ ersMode: "RAC" });
  check("3. a dialled one moves with the mode as before", dials(f1).brakeBiasPct === 59 && dials(f1).v4Bias?.dialled === true, `${dials(f1).brakeBiasPct}`);
}

// 4. Saved setups
{
  /** What the garage's Load leaves on the car */
  const load = (id: VehicleModelId, bias: number, savedOnV4: boolean, onV4 = true): LiveTunerState => {
    const car = make(id, onV4);
    const tyre = car.getTyreSetup();
    const tuner = { ...garageTunerFrom(dials(car)), ...savedTuner(id, { brakeBiasPct: bias }, savedOnV4, onV4) };
    car.setLiveTuner!(clampSetupToSheet(id, { chassis: car.getChassisSetup!(), tyre, tuner }, TYRE_SETUP_LIMITS[id], tyre, onV4).tuner);
    return dials(car);
  };
  const bad: string[] = [];
  for (const id of DIALLED) {
    const old = load(id, gamePct(id), false);
    if (old.v4Bias?.dialled || !same(old.brakeBiasPct, v4Pct(id))) bad.push(`${id} ${gamePct(id)} loads as ${old.brakeBiasPct}`);
  }
  none("4. a setup with only the game's own bias loads as V4's own, never dialled", bad);
  check("4. a changed one is kept", load("copa-montana", 72, false).brakeBiasPct === 72 && load("f12026-car", 60, false).brakeBiasPct === 60);
  check("4. … held to the car's range", load("copa-montana", 50, false).brakeBiasPct === row("copa-montana", make("copa-montana"), true)!.min);
  check("4. the game's own number set on V4 is the player's", load("copa-montana", 79, true).brakeBiasPct === 79 && load("f12026-car", 55.5, true).brakeBiasPct === 55.5);
  check("4. the Zonda's empty dial loads as V4's own, a changed one as set", load("zonda-c12r", 0, false).brakeBiasPct === 67.3 && load("zonda-c12r", 64.3, true).brakeBiasPct === 64.3);

  const share = (id: VehicleModelId, bias: number, savedOnV4: boolean, onV4: boolean) => {
    const code = encodeSetupShareCode(buildSharedSetup({ vehicle: id, tuner: { brakeBiasPct: bias }, onV4: savedOnV4 }));
    const car = make(id, onV4);
    return resolveSetupForCar(decodeSetupShareCode(code)!, id, car.getTyreSetup(), (t) => t, "hard", "balanced", garageTunerFrom(dials(car)), 0, "semi_pro", onV4).tuner.brakeBiasPct;
  };
  check(
    "4. share codes the same way",
    share("copa-montana", 79, false, true) === 63.5 && share("copa-montana", 72, false, true) === 72 && share("copa-montana", 79, true, true) === 79 && share("zonda-c12r", 64.3, true, true) === 64.3
  );
  check("4. V4's own bias in a V4 setup is the game's own on the game's physics", share("copa-montana", 63.5, true, false) === 79 && share("copa-montana", 72, true, false) === 72 && share("zonda-c12r", 67.3, true, false) === undefined);

  const slot = (id: VehicleModelId, patch: LiveTunerPreset["patch"], v4Bias?: true) => {
    const car = make(id);
    const [saved] = sanitizeLiveTunerPresets([{ ...DEFAULT_LIVE_TUNER_PRESETS[0], patch, ...(v4Bias ? { v4Bias } : {}) }]);
    car.setLiveTuner!(resolveLiveTunerPresetPatch(saved!, dials(car)));
    return dials(car);
  };
  check(
    "4. MPS slots the same way, in the mode they put on",
    !slot("f12026-car", { brakeBiasPct: 55, ersMode: "PSH" }).v4Bias?.dialled && !slot("copa-montana", { brakeBiasPct: 79 }).v4Bias?.dialled &&
      slot("copa-montana", { brakeBiasPct: 72 }).brakeBiasPct === 72 && slot("f12026-car", { brakeBiasPct: 55.5 }, true).brakeBiasPct === 55.5
  );
  const captured = captureLiveTunerPreset(dials(make("copa-montana")), DEFAULT_LIVE_TUNER_PRESETS[1]!);
  check("4. a slot saved on V4 is marked", captured.v4Bias === true && captured.patch.brakeBiasPct === 63.5);
}

// 5. The game's own physics
{
  const bad: string[] = [];
  for (const id of ALL) {
    const car = make(id, false);
    const st = dials(car);
    if (st.v4Bias || !same(st.brakeBiasPct, gamePct(id))) bad.push(`${id} shows ${st.brakeBiasPct}`);
    const q = row(id, car, false);
    if (q && !same(q.base, biasPct(configOf(id).brakes.front_bias))) bad.push(`${id}'s row starts at ${q.base}`);
    const tuner = { brakeBiasPct: st.brakeBiasPct };
    if (savedTuner(id, tuner, false, false) !== tuner) bad.push(`${id}'s saved dials are changed`);
    if (st.brakeBiasPct > 5 && sentBias(st) !== st.brakeBiasPct) bad.push(`${id} is sent ${sentBias(st)}`);
  }
  none("5. the game's own physics keeps its own bias, rows and saved dials", bad);
  check("5. no bias row on its Zonda", row("zonda-c12r", make("zonda-c12r", false), false) === undefined);
  check(
    "5. nothing it saves carries V4's mark",
    !("v4Bias" in buildSharedSetup({ vehicle: "copa-montana", tuner: { brakeBiasPct: 72 } })) && !("v4Bias" in captureLiveTunerPreset(dials(make("copa-montana", false)), { ...DEFAULT_LIVE_TUNER_PRESETS[1]!, v4Bias: true }))
  );
}

// 6. The simulation worker's car
{
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  const car = host.adopt(VEHICLE_MODELS["copa-montana"].createSim(track, null), "copa-montana", null);
  car.useV4Brakes!(v4BrakeFrontShare("copa-montana"));
  car.resetToStartGrid(false);
  for (let t = 0; t < 10; t++) {
    car.step(SIM_TICK_S, {});
    loop.advance(SIM_TICK_S);
    host.endFrame(true);
  }
  const worker = (loop.runtime.simulatedCar as SimulatorCar | null)?.getLiveTunerState?.();
  check("6. the worker's car has V4's bias, and the page reads it", worker?.brakeBiasPct === 63.5 && car.telemetry.liveTuner?.brakeBiasPct === 63.5 && car.telemetry.liveTuner.v4Bias?.dialled === false, `${worker?.brakeBiasPct}, ${car.telemetry.liveTuner?.brakeBiasPct}`);
}

// 7. The cold pressures
{
  const bad: string[] = [];
  const s = newV4SessionState();
  for (const id of ALL) {
    const car = make(id);
    if (!car.v4SessionState) continue;
    const c = configOf(id);
    for (const slot of car.tyreCompounds ?? []) {
      car.tireCompound = slot;
      car.v4SessionState(s);
      const own = defaultColdPressurePsi(compoundData(c, compoundForSlot(c.compoundSlots, slot)));
      if (s.coldPsi[0] !== own || s.coldPsi[1] !== own) bad.push(`${id} ${slot}: ${s.coldPsi[0]} for ${own}`);
    }
  }
  none("7. V4 gets the tyres' own cold pressures on every compound", bad);
  const car = make("lc26");
  const sheet = car.getTyreSetup();
  const set = (fl: number) => {
    car.setTyreSetup({ ...sheet, coldPressurePsi: { ...sheet.coldPressurePsi, fl } });
    car.v4SessionState!(s);
    return s.coldPsi[0];
  };
  const changed = set(sheet.coldPressurePsi.fl + 1);
  check("7. and the player's where they changed one", changed > 22.2 && changed < 22.6 && s.coldPsi[1] === 21.3, s.coldPsi.join(", "));
  check("7. … until they set it back", set(sheet.coldPressurePsi.fl) === 21.3, s.coldPsi.join(", "));
}

console.log(`\nV4 brake bias: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
