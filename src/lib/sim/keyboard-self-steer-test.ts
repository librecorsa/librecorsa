/**
 * The keyboard's self-steer default by physics: unset until the player moves its slider, then V4's own (0.7) on V4 and
 * the slider's default (0.5) on V3 (steering-assist.ts `resolveKeyboardSelfSteer`); saves, presets and Reset keep it
 * unset.
 *
 * Run: npx tsx src/lib/sim/keyboard-self-steer-test.ts
 */
import {
  ASSIST_PRESETS,
  ASSIST_SLIDERS,
  DEFAULT_DEVICE_ASSIST_TUNING,
  DEFAULT_STEERING_ASSIST,
  assistPresetDetail,
  assistPresets,
  deviceAssistTuning,
  keyboardSelfSteerDefault,
  matchingAssistPreset,
  resolveKeyboardSelfSteer,
  steeringAssistSettings,
  V4_KEYBOARD_SELF_STEER,
} from "./steering-assist";
import {
  DEFAULT_PLAYER_SETTINGS,
  parsePlayerSettings,
  resetKeyboardTuning,
  type PlayerSettings,
} from "../settings/player-settings";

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

const kbDefault = DEFAULT_PLAYER_SETTINGS.keyboardTuning;
const parsedKb = (selfSteerStrength: unknown) =>
  parsePlayerSettings({ keyboardTuning: { selfSteerStrength } }).keyboardTuning
    .selfSteerStrength;

// 1. The resolver
check(
  "1. defaults: 0.7 on V4, the slider's 0.5 on V3",
  keyboardSelfSteerDefault(true) === 0.7 &&
    V4_KEYBOARD_SELF_STEER === 0.7 &&
    keyboardSelfSteerDefault(false) === 0.5,
);
check(
  "1. unset resolves to the physics' default, a set one stays the player's",
  resolveKeyboardSelfSteer(kbDefault, true).selfSteerStrength === 0.7 &&
    resolveKeyboardSelfSteer(kbDefault, false).selfSteerStrength === 0.5 &&
    resolveKeyboardSelfSteer({ ...kbDefault, selfSteerStrength: 0.3 }, true)
      .selfSteerStrength === 0.3 &&
    resolveKeyboardSelfSteer({ ...kbDefault, selfSteerStrength: 0.3 }, false)
      .selfSteerStrength === 0.3 &&
    resolveKeyboardSelfSteer({ ...kbDefault, selfSteerStrength: 0 }, true)
      .selfSteerStrength === 0,
);
const v3 = steeringAssistSettings(DEFAULT_PLAYER_SETTINGS.padTuning, kbDefault);
const v4 = steeringAssistSettings(
  DEFAULT_PLAYER_SETTINGS.padTuning,
  kbDefault,
  true,
);
const v4Want = deviceAssistTuning(
  { ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: 0.7 },
  "keyboard",
);
check(
  "1. the assist: V3's default settings unchanged, V4's keyboard from 0.7, the pad the same on both",
  JSON.stringify(v3) === JSON.stringify(DEFAULT_STEERING_ASSIST) &&
    v4.keyboard.selfSteerResponse === v4Want.selfSteerResponse &&
    v4.keyboard.targetSlip === v4Want.targetSlip &&
    v4.keyboard.maxDynamicLimitReduction === v4Want.maxDynamicLimitReduction &&
    v4.keyboard.selfSteerResponse !== v3.keyboard.selfSteerResponse &&
    v4.keyboard.riseScale === v3.keyboard.riseScale &&
    JSON.stringify(v4.controller) === JSON.stringify(v3.controller),
  JSON.stringify({
    v3: v3.keyboard.selfSteerResponse,
    v4: v4.keyboard.selfSteerResponse,
  }),
);
const set = { ...kbDefault, selfSteerStrength: 0.85 };
check(
  "1. a set self-steer is the same on both physics",
  JSON.stringify(
    steeringAssistSettings(DEFAULT_PLAYER_SETTINGS.padTuning, set, true),
  ) ===
    JSON.stringify(
      steeringAssistSettings(DEFAULT_PLAYER_SETTINGS.padTuning, set, false),
    ),
);

// 2. Saves
check(
  "2. a save without one, or with the old default 0.5, loads unset; another value loads as set and clamped; a broken one the slider's default",
  parsedKb(undefined) === undefined &&
    parsedKb(0.5) === undefined &&
    parsedKb(0.35) === 0.35 &&
    parsedKb(0.7) === 0.7 &&
    parsedKb(2) === 1 &&
    parsedKb(-1) === 0 &&
    parsedKb("x") === 0.5,
  JSON.stringify([
    parsedKb(undefined),
    parsedKb(0.5),
    parsedKb(0.35),
    parsedKb(2),
    parsedKb("x"),
  ]),
);
const saved = JSON.parse(JSON.stringify(DEFAULT_PLAYER_SETTINGS)) as {
  keyboardTuning: Record<string, unknown>;
};
check(
  "2. the default settings save with no self-steer in them and load back unset, the rest of the keyboard tuning as it was",
  !("selfSteerStrength" in saved.keyboardTuning) &&
    parsePlayerSettings(saved).keyboardTuning.selfSteerStrength === undefined &&
    JSON.stringify(parsePlayerSettings(saved).keyboardTuning) ===
      JSON.stringify(kbDefault),
);
const own50 = { ...DEFAULT_PLAYER_SETTINGS, keyboardTuning: { ...kbDefault, selfSteerStrength: 0.5 } };
const own50Saved = JSON.parse(JSON.stringify(own50)) as { keyboardTuning: Record<string, unknown> };
check(
  "2. a 50 % the player set keeps 50 % through a save (the save marks itself), an older save's 0.5 still loads unset",
  own50Saved.keyboardTuning.selfSteerUnsetKept === true &&
    own50Saved.keyboardTuning.selfSteerStrength === 0.5 &&
    parsePlayerSettings(own50Saved).keyboardTuning.selfSteerStrength === 0.5 &&
    resolveKeyboardSelfSteer(parsePlayerSettings(own50Saved).keyboardTuning, true).selfSteerStrength === 0.5 &&
    parsePlayerSettings({ keyboardTuning: { selfSteerStrength: 0.5, selfSteerUnsetKept: false } }).keyboardTuning.selfSteerStrength === undefined &&
    parsePlayerSettings({ keyboardTuning: { selfSteerStrength: 0.5 } }).keyboardTuning.selfSteerUnsetKept === true &&
    parsePlayerSettings(undefined).keyboardTuning.selfSteerUnsetKept === true,
  JSON.stringify(own50Saved.keyboardTuning)
);
const pad = parsePlayerSettings({ padTuning: { selfSteerStrength: 0.5 } })
  .padTuning.selfSteerStrength;
check(
  "2. the pad's self-steer is untouched: a saved 0.5 stays 0.5, the default 0.5",
  pad === 0.5 && DEFAULT_PLAYER_SETTINGS.padTuning.selfSteerStrength === 0.5,
);
const reset = resetKeyboardTuning(
  { ...kbDefault, selfSteerStrength: 0.9 },
  ASSIST_SLIDERS.map((s) => s.key),
);
check(
  "2. resetting the keyboard's assist sliders leaves the self-steer unset",
  reset.selfSteerStrength === undefined && reset.dampingStrength === 0.5,
);

// 3. Presets
const v4Presets = assistPresets(keyboardSelfSteerDefault(true));
const balanced = v4Presets.find((p) => p.id === "balanced")!;
check(
  "3. V4's keyboard presets: Balanced's self-steer 0.7 (its label kept), the others as they are; V3's the presets themselves",
  balanced.tuning.selfSteerStrength === 0.7 &&
    balanced.label === ASSIST_PRESETS[0].label &&
    typeof balanced.label === "string" &&
    v4Presets.every((p, i) => p.id === "balanced" || p === ASSIST_PRESETS[i]) &&
    assistPresets(keyboardSelfSteerDefault(false)) === ASSIST_PRESETS &&
    ASSIST_PRESETS[0].tuning.selfSteerStrength === 0.5,
);
check(
  "3. unset matches Balanced on either physics; on V4 a set 0.5 is custom",
  matchingAssistPreset(resolveKeyboardSelfSteer(kbDefault, true), v4Presets)
    ?.id === "balanced" &&
    matchingAssistPreset(
      resolveKeyboardSelfSteer(kbDefault, false),
      assistPresets(),
    )?.id === "balanced" &&
    matchingAssistPreset(
      resolveKeyboardSelfSteer({ ...kbDefault, selfSteerStrength: 0.5 }, true),
      v4Presets,
    ) === undefined,
);
check(
  "3. Balanced's detail on V4 shows 70 %",
  assistPresetDetail(balanced.tuning).includes("70"),
  assistPresetDetail(balanced.tuning),
);

// 4. The settings rows (the keyboard's self-steer slider and preset), on a fake settings screen
type Row = {
  id: string;
  read: (env: unknown) => unknown;
  write: (env: unknown, v: unknown) => void;
  initial: (env: unknown) => unknown;
};
async function rows(): Promise<void> {
  try {
    const { assistSliders } = await import("../../components/settings/defs");
    const slider = (assistSliders("keyboard") as unknown as Row[]).find(
      (r) => r.id === "keyboard-selfSteerStrength",
    )!;
    const padSlider = (assistSliders("controller") as unknown as Row[]).find(
      (r) => r.id === "controller-selfSteerStrength",
    )!;
    const env = (
      v4Physics: boolean,
      settings: PlayerSettings = DEFAULT_PLAYER_SETTINGS,
    ) => {
      const e = {
        settings,
        v4Physics,
        update: (fn: (s: PlayerSettings) => PlayerSettings) =>
          (e.settings = fn(e.settings)),
      };
      return e;
    };
    const e4 = env(true);
    const shown = [
      slider.read(e4),
      slider.initial(e4),
      slider.read(env(false)),
      slider.initial(env(false)),
    ];
    slider.write(e4, 0.4);
    const moved = e4.settings.keyboardTuning.selfSteerStrength;
    slider.write(e4, slider.initial(e4));
    const back = e4.settings.keyboardTuning.selfSteerStrength;
    slider.write(e4, 0.7000000001);
    const near = e4.settings.keyboardTuning.selfSteerStrength;
    check(
      "4. the slider: 70 % unset on V4, 50 % on V3; moved it is set; Reset (or moved back onto the default) unset again",
      JSON.stringify(shown) === JSON.stringify([0.7, 0.7, 0.5, 0.5]) &&
        moved === 0.4 &&
        back === undefined &&
        near === undefined &&
        padSlider.read(env(true)) === 0.5,
      JSON.stringify({ shown, moved, back, near }),
    );
  } catch (err) {
    check("4. the settings rows load", false, String(err));
  }
}

void rows().then(() => {
  console.log(
    failures
      ? `\n${failures} of ${checks} checks failed.`
      : `\nAll ${checks} keyboard self-steer checks passed.`,
  );
  process.exit(failures ? 1 : 0);
});
