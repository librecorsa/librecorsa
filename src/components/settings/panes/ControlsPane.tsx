"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow } from "@/components/ui";
import { ConnectedDevicesCard, detectedDevice, DeviceTiles, DEVICES } from "@/components/menu/steps/DeviceStep";
import { KeyboardSetup } from "@/components/menu/steps/KeyboardStep";
import { ControllerSetup } from "@/components/menu/steps/ControllerStep";
import { WheelSetup } from "@/components/menu/steps/WheelStep";
import { useGamepads } from "@/components/menu/useMenuNav";
import type { InputDevice } from "@/lib/input/device-input";
import { isTouchDevice } from "@/lib/input/touch-input";
import { touchPartsMoved } from "@/lib/settings/touch-parts";
import {
  tiltDeadZone,
  tiltInvert,
  tiltLinearity,
  tiltRange,
  tiltSteer,
  touchAutoBrake,
  touchAutoThrottle,
  touchInset,
  touchLayout,
  touchLift,
  touchMode,
  touchOpacity,
  touchPreset,
  touchSize,
  touchSteerSensitivity,
  touchVibrate,
  touchVibrationKinds,
} from "../defs";
import { useSettingsEnv } from "../env";
import { SettingsCard } from "../fields";
import { TouchPlacement } from "../TouchPlacement";
import { TiltCalibration } from "../TiltCalibration";

/**
 * Settings > Controls > Device: the device the game drives with is chosen here and only here (bug F02: looking at
 * another device's tab never changes it)
 */
export function DeviceTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.controls");
  const pads = useGamepads();
  return (
    <>
      <SettingsCard title={tx("activeDevice")}>
        <DeviceTiles
          choices={DEVICES}
          value={env.settings.device}
          detected={detectedDevice(pads)}
          onPick={(d) => env.update((s) => ({ ...s, device: d as InputDevice }))}
          first
        />
      </SettingsCard>
      <ConnectedDevicesCard />
      {env.onRunSetup ? (
        <SettingsCard title={tx("quickSetup")}>
          <SettingRow label={tx("runSetupWizard")}>
            <Button size="sm" variant="secondary" onClick={env.onRunSetup}>
              {tx("runSetup")}
            </Button>
          </SettingRow>
        </SettingsCard>
      ) : null}
    </>
  );
}

export const KeyboardTab = () => <KeyboardSetup essentials />;
export const ControllerTab = ControllerSetup;
export const WheelTab = () => <WheelSetup first />;

export const TOUCH_ROWS = [touchLayout, touchSteerSensitivity, touchAutoThrottle, touchAutoBrake];
export const TOUCH_VIBRATION_ROWS = [touchVibrate, ...touchVibrationKinds];
export const TILT_ROWS = [tiltSteer, tiltRange, tiltLinearity, tiltDeadZone, tiltInvert];
export const PLACEMENT_ROWS = [touchSize, touchInset, touchLift, touchOpacity];

export function TouchTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.controls");
  const screen = useTranslations("settings.screen");
  const { touch } = env.settings;
  // The meter and Recentre only where tilt can steer: a touch screen, with Tilt to steer (or the controller's phone tilt) on
  const [touchScreen] = useState(isTouchDevice);
  // The live editor frames the touch controls only where they are up on this device
  const shown = touch.mode === "on" || (touch.mode === "auto" && touchScreen);
  return (
    <>
      <SettingsCard title={tx("touch")} rows={shown ? [touchMode, touchPreset] : [touchMode]} first>
        {env.onEditHudLayout && shown ? (
          <SettingRow label={tx("touchPlacement.edit")} hint={tx("touchPlacement.editHint")}>
            <Button size="sm" variant="secondary" onClick={() => env.onEditHudLayout?.({ category: "controls", tab: "touch" })}>
              {tx("touchPlacement.editButton")}
            </Button>
          </SettingRow>
        ) : null}
      </SettingsCard>
      <SettingsCard title={screen("steeringPedals")} rows={TOUCH_ROWS} />
      <SettingsCard title={tx("vibration")} rows={TOUCH_VIBRATION_ROWS} />
      <SettingsCard
        title={tx("tilt.title")}
        rows={TILT_ROWS}
        resetWhat={tx("tilt.resetWhat")}
        extraReset={{
          changed: touch.tiltZeroDeg !== null,
          reset: () => env.update((s) => ({ ...s, touch: { ...s.touch, tiltZeroDeg: null } })),
        }}
      >
        {touchScreen && (touch.tiltSteer || env.settings.padTuning.phoneTilt) ? <TiltCalibration /> : null}
      </SettingsCard>
      <SettingsCard
        title={tx("touchPlacement.title")}
        rows={PLACEMENT_ROWS}
        extraReset={{
          changed: touchPartsMoved(touch.parts),
          reset: () => env.update((s) => ({ ...s, touch: { ...s.touch, parts: {} } })),
        }}
        resetWhat={tx("touchPlacement.resetWhat")}
      >
        <TouchPlacement />
      </SettingsCard>
    </>
  );
}
