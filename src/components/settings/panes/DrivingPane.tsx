"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import {
  DEFAULT_DEVICE_ASSIST_TUNING,
  assistPresetDetail,
  assistPresets,
  matchingAssistPreset,
  resolveKeyboardSelfSteer,
} from "@/lib/sim/steering-assist";
import { AssistCurve } from "@/components/menu/steps/setup-ui";
import {
  assistLevel,
  assistSliders,
  autoClutch,
  autoGearbox,
  autoOvertake,
  brakeHelp,
  controllerSteerAssist,
  ghost,
  keyAssistRowOff,
  keyboardSelfSteerUnset,
  padAssistRowOff,
  pedalHelpStrength,
  pitGuide,
  practiceDamage,
  RACING_LINE_OPTION_ROWS,
  racingLine,
  launch,
  tcAbs,
  throttleHelp,
} from "../defs";
import { useSettingsEnv } from "../env";
import { choice, SettingsCard, type RowDef } from "../fields";

export const DRIVING_AIDS = [assistLevel, tcAbs, autoGearbox, autoClutch, autoOvertake, launch];
export const PEDAL_HELP = [throttleHelp, brakeHelp, pedalHelpStrength];
export const ON_TRACK = [practiceDamage, ghost];
export const LINE_ROWS = [racingLine, ...RACING_LINE_OPTION_ROWS, pitGuide];

export function AssistsTab() {
  const tx = useTranslations("settings.driving");
  return (
    <>
      <SettingsCard title={tx("drivingAids")} first rows={DRIVING_AIDS} />
      <SettingsCard title={tx("pedalHelp")} rows={PEDAL_HELP} />
      <SettingsCard title={tx("onTrack")} rows={ON_TRACK} />
    </>
  );
}

export function RacingLineTab() {
  const tx = useTranslations("settings.driving");
  return <SettingsCard title={tx("lineOptions")} first rows={LINE_ROWS} />;
}

/**
 * A device's steering assist preset, as a list chosen once (a preset replaces the tuning below it). The keyboard's
 * Balanced has the physics' own self-steer (V4's on V4: `keyboardSelfSteerUnset`) and leaves it unset
 */
function presetRow(device: "keyboard" | "controller"): RowDef {
  type Env = ReturnType<typeof useSettingsEnv>;
  const tuningOf = (env: Env) =>
    device === "keyboard" ? resolveKeyboardSelfSteer(env.settings.keyboardTuning, env.v4Physics === true) : env.settings.padTuning;
  const presetsOf = (env: Env) => (device === "keyboard" ? assistPresets(keyboardSelfSteerUnset(env)) : assistPresets());
  return choice("select", {
    id: `${device}-assistPreset`,
    get label() { return t("settings.rows.steeringPreset.label"); },
    hint: (env) => {
      const p = matchingAssistPreset(tuningOf(env), presetsOf(env));
      return p ? assistPresetDetail(p.tuning, env.steerLockDeg) : t("settings.rows.steeringPreset.custom");
    },
    advanced: true,
    off: device === "keyboard" ? keyAssistRowOff : padAssistRowOff,
    options: (env) => [
      ...presetsOf(env).map((p) => ({ id: p.id, label: p.label, detail: assistPresetDetail(p.tuning, env.steerLockDeg) })),
      { id: "custom", label: t("settings.rows.steeringPreset.options.custom"), disabled: true },
    ],
    read: (env) => matchingAssistPreset(tuningOf(env), presetsOf(env))?.id ?? "custom",
    write: (env, id) => {
      const preset = presetsOf(env).find((p) => p.id === id);
      if (!preset) return;
      env.update((s) =>
        device === "keyboard"
          ? {
              ...s,
              keyboardTuning: { ...s.keyboardTuning, ...preset.tuning, ...(preset.id === "balanced" ? { selfSteerStrength: undefined } : {}) },
            }
          : { ...s, padTuning: { ...s.padTuning, ...preset.tuning } },
      );
    },
    initial: (env) => {
      const unset = { ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: undefined };
      const tuning = device === "keyboard" ? resolveKeyboardSelfSteer(unset, env.v4Physics === true) : DEFAULT_DEVICE_ASSIST_TUNING;
      return matchingAssistPreset(tuning, presetsOf(env))?.id ?? "balanced";
    },
  });
}

export const KEYBOARD_ROWS = [presetRow("keyboard"), ...assistSliders("keyboard")];
export const CONTROLLER_ROWS = [controllerSteerAssist, presetRow("controller"), ...assistSliders("controller")];

/** Settings > Driving > Steering help: how the keyboard and controller steering assists catch the car */
export function SteeringHelpTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.driving");
  const lock = env.steerLockDeg ?? 30;
  const padFirst = env.settings.device === "controller";
  const keyboard = (
    <SettingsCard title={tx("keyboardSteering")} rows={KEYBOARD_ROWS} first={!padFirst}>
      <div className="max-w-[280px] pt-2">
        <AssistCurve tuning={resolveKeyboardSelfSteer(env.settings.keyboardTuning, env.v4Physics === true)} device="keyboard" lockDeg={lock} />
      </div>
    </SettingsCard>
  );
  const controller = (
    <SettingsCard title={tx("controllerSteering")} rows={CONTROLLER_ROWS} first={padFirst}>
      <div className="max-w-[280px] pt-2">
        <AssistCurve tuning={env.settings.padTuning} device="controller" lockDeg={lock} />
      </div>
    </SettingsCard>
  );
  return padFirst ? <>{controller}{keyboard}</> : <>{keyboard}{controller}</>;
}
