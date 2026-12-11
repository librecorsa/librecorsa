/**
 * Headless checks for steering-wheel LCD state (popups, DRS strip, compound-aware tyre temps),
 * live-tuner MPS rotary presets, open-wheel mandatory two-dry-compound rules, and DRS close cue defaults.
 *
 *   npx tsx scripts/verify/verify-sim-enhancements.ts
 */
import {
  WHEEL_POPUP_DURATION_MS,
  WheelPopupTracker,
} from "../../src/lib/render/steering-display-state";
import {
  captureLiveTunerPreset,
  DEFAULT_LIVE_TUNER_PRESETS,
  matchingLiveTunerPresetIndex,
  MPS_PRESET_COUNT,
  resolveLiveTunerPresetPatch,
  sanitizeLiveTunerPresets,
} from "../../src/lib/sim/live-tuner-presets";
import { PitStopManager } from "../../src/lib/sim/pit/pit-stop";
import { parsePlayerSettings } from "../../src/lib/settings/player-settings";
import type { LiveTunerState } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(62)} ${detail}`);
  if (!ok) failures.push(name);
};

const baseTuner: LiveTunerState = {
  tcLevel: 3,
  tc2Level: 4,
  tcSlipAngleLevel: 0,
  hasTcSlipAngle: false,
  hasCockpitDiff: true,
  absLevel: 0,
  brakeBiasPct: 56.0,
  brakeMigrationPct: 2.0,
  diffEntry: 4,
  diffMid: 5,
  diffExit: 5,
  diffActivePhase: "MID",
  diffLockingTorqueNm: 120,
  engineMap: 2,
  ersMode: "RAC",
  hasErs: true,
  motorDeployKw: null,
  regenKw: null,
  motorDeployStepsKw: [],
  regenStepsKw: [],
  absAllowed: false,
  tcCutFraction: 0,
  absCutPerWheel: [0, 0, 0, 0],
  mgukGearClipFraction: 1,
};

// ---------------------------------------------------------------------------
console.log("== Steering-wheel LCD state");
{
  // Temporary popup tracker
  const tracker = new WheelPopupTracker();
  check("First frame baseline shows no popup", tracker.observe({ runId: 1, liveTuner: baseTuner }, 1000) === null);
  const bbPopup = tracker.observe({ runId: 1, liveTuner: { ...baseTuner, brakeBiasPct: 56.5 } }, 1200);
  check(
    "Brake bias change triggers BRAKE BIAS popup",
    bbPopup?.title === "BRAKE BIAS" && bbPopup.value === "56.5%",
    JSON.stringify(bbPopup)
  );
  check(
    "Popup stays active before duration expires",
    tracker.observe({ runId: 1, liveTuner: { ...baseTuner, brakeBiasPct: 56.5 } }, 1200 + WHEEL_POPUP_DURATION_MS - 10) !== null
  );
  check(
    "Popup clears after duration expires",
    tracker.observe({ runId: 1, liveTuner: { ...baseTuner, brakeBiasPct: 56.5 } }, 1200 + WHEEL_POPUP_DURATION_MS) === null
  );
  const presetPopup = tracker.observe(
    { runId: 1, liveTuner: { ...baseTuner, brakeBiasPct: 56.5, engineMap: 1, ersMode: "PSH" } },
    3000,
    { name: "Quali", seq: 1 }
  );
  check(
    "MPS preset shows MPS PRESET popup without dial overwrite",
    presetPopup?.title === "MPS PRESET" && presetPopup.value === "QUALI",
    JSON.stringify(presetPopup)
  );
  check(
    "Run restart resets baseline silently without flashing",
    tracker.observe({ runId: 2, liveTuner: { ...baseTuner, brakeBiasPct: 58.0 } }, 4000, { name: "Quali", seq: 1 }) === null
  );
}

// ---------------------------------------------------------------------------
console.log("\n== Live-tuner MPS presets & DRS close cue default");
{
  const quali = DEFAULT_LIVE_TUNER_PRESETS[0];
  const f1Patch = resolveLiveTunerPresetPatch(quali, baseTuner);
  check("F1 car keeps ersMode and omits untouched brakeBiasPct", f1Patch.ersMode === "PSH" && f1Patch.brakeBiasPct === undefined);
  const nonErsPatch = resolveLiveTunerPresetPatch(quali, { ...baseTuner, hasErs: false, absAllowed: false });
  check("Non-ERS car strips ersMode from preset patch", nonErsPatch.ersMode === undefined && nonErsPatch.engineMap === 1);

  const raceMatched = matchingLiveTunerPresetIndex(DEFAULT_LIVE_TUNER_PRESETS, baseTuner);
  check("Base tuner matches Race preset (slot 1)", raceMatched === 1, `idx=${raceMatched}`);

  const captured = captureLiveTunerPreset({ ...baseTuner, brakeBiasPct: 54.5, engineMap: 4 }, DEFAULT_LIVE_TUNER_PRESETS[2]);
  check("Capture stores current bias and map into slot", captured.patch.brakeBiasPct === 54.5 && captured.patch.engineMap === 4);

  const sanitized = sanitizeLiveTunerPresets([{ name: "Custom", shortLabel: "cstm", patch: { brakeBiasPct: 99, engineMap: 3 } }]);
  check(
    "Sanitizer clamps out-of-range values and fills missing slots",
    sanitized.length === MPS_PRESET_COUNT && sanitized[0].patch.brakeBiasPct === 80 && sanitized[0].shortLabel === "CSTM"
  );

  const parsed = parsePlayerSettings({ hud: { drsCloseBeep: true }, tunerPresets: sanitized });
  check("Settings parser round-trips drsCloseBeep and tunerPresets", parsed.hud.drsCloseBeep === true && parsed.tunerPresets[0].name === "Custom");
}

// ---------------------------------------------------------------------------
console.log("\n== Open-wheel mandatory two-dry-compound rule");
{
  const pit = new PitStopManager(null, "soft");
  pit.twoDryCompoundsRequired = true;
  const r0 = pit.update({ dtS: 0.016, lane: null, trackS: 0, speedMs: 50, damage: 0, punctures: 0, canService: true });
  check("PitStopManager reports unsatisfied on single dry compound", r0.telemetry.twoDryCompoundsRequired === true && r0.telemetry.twoDryCompoundsSatisfied === false);
  pit.noteCompound("medium");
  const r1 = pit.update({ dtS: 0.016, lane: null, trackS: 0, speedMs: 50, damage: 0, punctures: 0, canService: true });
  check("PitStopManager reports satisfied once second dry compound fitted", r1.telemetry.twoDryCompoundsSatisfied === true);
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(", ")}` : "\nAll sim-enhancements checks passed.");
process.exit(failures.length ? 1 : 0);
