import React from "react";
import { t } from "@/i18n/runtime";
import { AccountPanel } from "@/components/account/AccountPanel";
import { ForceFeedbackSetup } from "@/components/menu/steps/WheelStep";
import type { IconName } from "@/components/ui/icons";
import type { RowDef } from "./fields";
import type { SettingsEnv } from "./env";
import * as rows from "./defs";
import * as driving from "./panes/DrivingPane";
import * as controls from "./panes/ControlsPane";
import * as display from "./panes/DisplayPane";
import * as audio from "./panes/AudioPane";
import { DataTab, DriverTab } from "./panes/ProfilePane";
import { DesktopSettings } from "./DesktopSettings";
import { PhoneLinkTab } from "./PhoneLinkSettings";

export type SettingsCategory = "driving" | "controls" | "wheel" | "display" | "hud" | "interface" | "audio" | "profile";

export interface SettingsTab {
  id: string;
  label: string;
  page: React.ReactNode;
  /** Live row definitions and the headings of bespoke controls. No offscreen pages or input listeners for search. */
  entries?: (env: SettingsEnv) => readonly (RowDef | string)[];
}

export interface Category {
  id: SettingsCategory;
  label: string;
  icon: IconName;
  tabs: SettingsTab[];
  summary?: string[];
}

/** Read names when the locale changes. Keep the same destinations for direct links, browsing and search. */
export function settingsSections(touch: boolean, accounts: boolean, desktop: boolean, windows: boolean): Category[] {
  const touchTab: SettingsTab = {
    id: "touch",
    label: t("settings.screen.tabs.controls.touch"),
    page: <controls.TouchTab />,
    entries: (env) => [
      rows.touchMode,
      ...(env.settings.touch.mode === "on" || (env.settings.touch.mode === "auto" && touch)
        ? [rows.touchPreset, t("settings.controls.touchPlacement.edit")]
        : []),
      ...controls.TOUCH_ROWS, ...controls.TOUCH_VIBRATION_ROWS, ...controls.TILT_ROWS, ...controls.PLACEMENT_ROWS,
      t("settings.controls.vibration"), t("settings.controls.tilt.title"), t("settings.controls.touchPlacement.title"),
    ],
  };
  return [
    {
      id: "driving", label: t("settings.screen.categories.driving"), icon: "assists",
      tabs: [
        {
          id: "assists", label: t("settings.screen.tabs.driving.assists"), page: <driving.AssistsTab />,
          entries: () => [...driving.DRIVING_AIDS, ...driving.PEDAL_HELP, ...driving.ON_TRACK],
        },
        { id: "line", label: rows.racingLine.label, page: <driving.RacingLineTab />, entries: () => driving.LINE_ROWS },
        {
          id: "steering", label: t("settings.screen.tabs.driving.steering"), page: <driving.SteeringHelpTab />,
          entries: () => [
            t("settings.driving.keyboardSteering"), ...driving.KEYBOARD_ROWS,
            t("settings.driving.controllerSteering"), ...driving.CONTROLLER_ROWS,
          ],
        },
      ],
    },
    {
      id: "controls", label: t("settings.screen.categories.controls"), icon: "controls",
      tabs: [
        ...(touch ? [touchTab] : []),
        {
          id: "device", label: t("settings.screen.tabs.controls.device"), page: <controls.DeviceTab />,
          entries: () => [t("settings.controls.activeDevice"), t("setup.connectedDevices.title"), t("settings.controls.quickSetup")],
        },
        {
          id: "keyboard", label: t("settings.screen.tabs.controls.keyboard"), page: <controls.KeyboardTab />,
          entries: () => [t("setup.keyBindings.title"), ...rows.mouseRows, ...rows.keyboardFeel, t("setup.fixedKeys.title")],
        },
        {
          id: "controller", label: t("settings.screen.tabs.controls.controller"), page: <controls.ControllerTab />,
          entries: () => [
            t("setup.steeringFeel.title"), rows.steerStick, rows.vibration, t("setup.vibrationKinds.title"), ...rows.vibrationKinds, rows.aidsInGrips, t("setup.inputCheck.title"),
            t("setup.padButtons.title"), t("setup.padButtons.pedals"), rows.phoneTilt, ...rows.freeLookRows,
            ...rows.controllerFineTuning, rows.triggerRumble, rows.triggerSlip, rows.gamepadEvents,
          ],
        },
        ...(!touch ? [touchTab] : []),
        // SteerLink runs on Windows only: nothing about it appears anywhere else
        ...(windows ? [{
          id: "phoneLink", label: t("settings.screen.tabs.controls.phoneLink"), page: <PhoneLinkTab />,
          entries: () => ["SteerLink", t("settings.phoneLink.controls"), t("settings.phoneLink.shiftCues")],
        }] : []),
      ],
    },
    {
      id: "wheel", label: t("settings.screen.categories.wheel"), icon: "wheel",
      summary: [t("setup.wheel.calibrate"), t("setup.pedals.title"), t("settings.screen.categories.ffb")],
      tabs: [
        {
          id: "wheel", label: t("settings.screen.tabs.controls.wheel"), page: <controls.WheelTab />,
          entries: () => [
            t("setup.wheel.calibrate"), t("setup.wheel.rotation"), t("setup.pedals.title"), rows.wheelBrakeCurve,
            ...rows.wheelSteerFilters, t("setup.wheel.steeringFilters"), t("setup.wheelButtons.title"), t("setup.supportedWheels.title"),
          ],
        },
        {
          id: "ffb", label: t("settings.screen.categories.ffb"), page: <ForceFeedbackSetup first />,
          entries: (env) => [
            rows.ffbOn, rows.ffbStrength, t("setup.forces.invert"), t("setup.forces.testDirection"),
            ...(env.settings.wheel.ffbEnabled
              ? [t("setup.forces.connection"), t("setup.forces.effects"), ...rows.ffbEffects, ...rows.ffbFineTuning, rows.collisionGuard]
              : []),
          ],
        },
      ],
    },
    {
      id: "display", label: t("settings.screen.categories.display"), icon: "display",
      tabs: [
        {
          id: "graphics", label: t("settings.screen.tabs.display.graphics"), page: <display.GraphicsTab />,
          entries: (env) => [
            ...display.GRAPHICS_ROWS, t("settings.screen.imageQuality"), ...display.imageRows(env),
            t("settings.screen.performance"), ...display.PERFORMANCE_ROWS, t("settings.display.graphics.vr"),
          ],
        },
        {
          id: "camera", label: t("settings.screen.tabs.display.camera"), page: <display.CameraTab />,
          entries: () => [
            ...display.CAMERA_ROWS, t("settings.display.camera.adjustSeat"), t("settings.display.camera.resetSeats"),
            t("settings.display.camera.freeCamera"), t("settings.display.camera.tvCamera"), ...rows.cameraFeelRows,
          ],
        },
        {
          id: "screens", label: t("settings.screen.tabs.display.screens"), page: <display.ScreensTab />,
          entries: () => [...display.SCREEN_ROWS, rows.trueFov, rows.sideScale],
        },
        // Only in the desktop app (lc-desktop's "window" feature): nothing about it appears anywhere else
        ...(desktop ? [{
          id: "desktop", label: t("settings.screen.tabs.display.desktop"), page: <DesktopSettings />,
          entries: () => [
            t("settings.desktop.window"), t("settings.desktop.ffb"), t("settings.desktop.telemetry"),
            t("settings.desktop.offline"), t("settings.desktop.status"),
          ],
        }] : []),
      ],
    },
    {
      id: "hud", label: t("settings.screen.tabs.display.hud"), icon: "hud",
      tabs: [
        {
          id: "layout", label: t("settings.display.layout.title"), page: <display.HudLayoutTab />,
          entries: () => [rows.hudSize, t("settings.display.placement.edit"), t("settings.display.placement.editButton")],
        },
        {
          id: "instruments", label: t("settings.screen.instruments"), page: <display.HudInstrumentsTab />,
          entries: (env) => [
            ...display.INSTRUMENT_ROWS, ...display.TIMING_ROWS, ...(env.settings.hud.preset === "touring" ? rows.gtLikeRows : []),
          ],
        },
        {
          id: "messages", label: rows.raceMessages.label, page: <display.HudMessagesTab />,
          entries: () => [...display.NOTICE_ROWS, ...display.PRESENTATION_ROWS],
        },
      ],
    },
    {
      id: "audio", label: t("settings.screen.categories.audio"), icon: "audio",
      tabs: [
        {
          id: "main", label: t("settings.audio.sound"), page: <audio.SoundTab />,
          entries: () => [...audio.VOLUME_ROWS, ...audio.UI_AUDIO_ROWS],
        },
        {
          id: "cues", label: t("settings.audio.cockpitCues"), page: <audio.CuesTab />,
          entries: () => [...audio.SPOTTER_ROWS, ...audio.CUE_ROWS],
        },
        { id: "music", label: t("settings.audio.music"), page: <audio.MusicTab />, entries: () => audio.MUSIC_ROWS },
      ],
    },
    {
      id: "interface", label: t("settings.screen.tabs.display.interface"), icon: "accessibility",
      summary: [t("settings.display.interface.language"), t("settings.display.interface.units"), t("settings.display.interface.sizeColour")],
      tabs: [{
        id: "main", label: t("settings.screen.tabs.display.interface"), page: <display.InterfaceTab />,
        entries: () => [rows.language, t("settings.display.interface.units"), ...display.UNIT_ROWS, rows.uiScale, rows.palette],
      }],
    },
    {
      id: "profile", label: t("settings.screen.categories.profile"), icon: "profile",
      tabs: [
        { id: "driver", label: t("settings.screen.tabs.profile.driver"), page: <DriverTab />, entries: () => [rows.autoUpload] },
        ...(accounts ? [{ id: "account", label: t("settings.screen.tabs.profile.account"), page: <AccountPanel where="settings" /> }] : []),
        {
          id: "data", label: t("settings.screen.tabs.profile.data"), page: <DataTab />,
          entries: () => [
            t("settings.profile.data.driverKey"), t("settings.profile.data.saveAllLabel"), t("settings.profile.data.privacy"),
            rows.anonymousUsage, rows.telemetryOut, t("settings.profile.data.udpPort"),
            t("settings.profile.data.resetAll"), t("settings.profile.data.clear"),
          ],
        },
      ],
    },
  ];
}
