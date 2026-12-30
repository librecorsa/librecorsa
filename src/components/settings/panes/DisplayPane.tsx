"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, Disclosure, SettingRow, StatusBanner } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { KeyCap } from "@/components/ui/prompts";
import { usePhoneLayout } from "@/components/hud/styles/PhoneHud";
import { isTouchDevice } from "@/lib/input/touch-input";
import { keyLabel, padButtonLabel } from "@/lib/input/bindings";
import { DEFAULT_HUD_PRESET, type HudPreset } from "@/lib/settings/hud-layouts";
import { SoftwareRenderNotice } from "@/components/menu/SoftwareRenderNotice";
import { GtSimCard } from "../gt-sim-rows";
import { TinyPedalCard } from "../tinypedal-rows";
import {
  autoQuality,
  autoQualityMinScale,
  cameraFeelRows,
  displayTimePose,
  lowLatencyCanvas,
  maxVisibleCars,
  perfOverlay,
  roadDetailBlur,
  boardWidget,
  deltaBar,
  defaultView,
  driverBody,
  carMirrors,
  engineeringTelemetry,
  fieldOfView,
  frameRate,
  frameRateCustom,
  fullPodium,
  headMovement,
  helmetCam,
  haloPillar,
  wheelScreen,
  helmetCamStrength,
  inputTrace,
  towerGaps,
  mapMode,
  phoneMap,
  splitGaps,
  hotLapTarget,
  mfdAutoCollapse,
  hudSize,
  lapSummary,
  mirror,
  language,
  palette,
  playerNames,
  preRaceShow,
  raceEventCards,
  noticeSize,
  raceMessages,
  gtLikeRows,
  pressureUnit,
  quality,
  customRows,
  radar,
  renderScale,
  sharpLow,
  sharpen,
  speedUnit,
  upscale,
  temperatureUnit,
  uiScale,
  screensMode,
  screenSize,
  screenDistance,
  screenBezel,
  sideAngle,
  eyeHeight,
  trueFov,
  sideScale,
  screenAspectNow,
} from "../defs";
import { ScreensDiagram } from "../ScreensDiagram";
import {
  looksLikeTriple,
  physicalVerticalFovDeg,
  screenRig,
  totalHorizontalFovDeg,
  tripleFits,
  tripleViews,
} from "@/lib/display/screen-layout";
import { clampFov } from "@/lib/settings/player-settings";
import { PHONE_HUD_PARTS, layoutMoved, withLayoutParts } from "@/lib/settings/hud-parts";
import { customInUse } from "@/lib/render/custom-graphics";
import type { GraphicsQuality } from "@/lib/render/graphics-preset";
import { useSettingsEnv, type SettingsEnv } from "../env";
import { SettingsCard } from "../fields";
import { HUD_TOUCH_NOTE, HudLayoutPicker } from "../HudLayoutPicker";

/** The HUD layout card: every layout as a picture, one tap to choose (the same picker as the pause menu and setup) */
function HudLayoutCard({ phone }: { phone: boolean }) {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.layout");
  const preset = env.settings.hud.preset;
  const setPreset = (id: HudPreset) => env.update((s) => ({ ...s, hud: { ...s.hud, preset: id } }));
  return (
    <SettingsCard
      title={tx("title")}
      description={!phone && isTouchDevice() ? HUD_TOUCH_NOTE : undefined}
      extraReset={{ changed: preset !== DEFAULT_HUD_PRESET, reset: () => setPreset(DEFAULT_HUD_PRESET) }}
      resetWhat={tx("resetWhat")}
    >
      <HudLayoutPicker value={preset} onChange={setPreset} navDefault={!phone} />
    </SettingsCard>
  );
}

export const GRAPHICS_ROWS = [quality, frameRate, frameRateCustom, autoQuality, autoQualityMinScale, perfOverlay];
export const PERFORMANCE_ROWS = [maxVisibleCars, displayTimePose, lowLatencyCanvas];
export const imageRows = (env: SettingsEnv) => [
  renderScale,
  // Ultra's upscaling is Ultra's own (WebGPU's temporal resolve): the row shows only while Ultra is chosen
  ...(env.settings.graphics.quality === "ultra" && env.ultraAvailable ? [upscale] : []),
  sharpLow,
  sharpen,
  roadDetailBlur,
  carMirrors,
  driverBody,
];

export function GraphicsTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.graphics");
  const screen = useTranslations("settings.screen");
  const presets = useTranslations("settings.rows.quality.options");
  const preset = (q: GraphicsQuality) => presets(q);
  // VR runs on WebGL only: on Ultra (the WebGPU renderer) it is not offered, rather than rebuilding the session on
  // WebGL first (the headset's request needs the click itself, which a rebuild of a few seconds would outlast)
  const vrOff = !env.vrSupported ? tx("vrOff") : env.vrNeedsWebGL ? tx("vrUltra") : null;
  return (
    <>
      <SoftwareRenderNotice spot="settings" />
      <SettingsCard title={tx("title")} before={<RendererStatusRow />} rows={GRAPHICS_ROWS} first />
      {customInUse(env.settings.graphics) && (
        <SettingsCard title={tx("customTitle")} description={tx("customHint", { preset: preset(env.settings.graphics.quality) })} rows={customRows} />
      )}
      <SettingsCard title={screen("imageQuality")} rows={imageRows(env)} />
      <SettingsCard title={screen("performance")} rows={PERFORMANCE_ROWS}>
        <SettingRow
          label={tx("vr")}
          disabled={vrOff !== null}
          disabledReason={vrOff ?? undefined}
        >
          <Badge tone="warn" size="sm">
            {tx("experimental")}
          </Badge>
          <Button size="sm" variant="secondary" disabledReason={vrOff ?? undefined} disabled={env.vrActive} onClick={() => env.onEnterVr?.()}>
            {env.vrActive ? tx("inVr") : tx("enterVr")}
          </Button>
        </SettingRow>
      </SettingsCard>
    </>
  );
}

/** The lines of a switch still waiting: the label, with Switch now on offer, and without */
const WAITING = {
  toUltra: ["ultraWaiting", "ultraWaitingHint", "ultraWaitingLater"],
  fromUltra: ["ultraLeaving", "ultraLeavingHint", "ultraLeavingLater"],
  graphics: ["graphicsWaiting", "graphicsWaitingHint", "graphicsWaitingLater"],
} as const;

/**
 * The renderer, said plainly when it isn't the one the preset asks for: a switch to or from Ultra or Very Low still
 * waiting (picked in the car: Switch now restarts the drive with it, where it can), or Ultra drawn as High on WebGL
 * because WebGPU failed in this browser lately (Try again)
 */
function RendererStatusRow() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.graphics");
  const status = env.rendererStatus;
  if (!status) return null;
  if (status.kind === "ultraOnWebGL") {
    return (
      <SettingRow label={tx("ultraOnWebGL")} hint={tx("ultraOnWebGLHint")}>
        <Button size="sm" variant="secondary" onClick={status.onTryAgain}>
          {tx("tryAgain")}
        </Button>
      </SettingRow>
    );
  }
  const [label, now, later] = WAITING[status.kind];
  const hint = status.onSwitchNow ? tx(now) : tx(later);
  return (
    <SettingRow label={tx(label)} hint={hint} disabled={!status.onSwitchNow} disabledReason={hint}>
      <Button size="sm" variant="secondary" disabledReason={status.onSwitchNow ? undefined : hint} onClick={() => status.onSwitchNow?.()}>
        {tx("switchNow")}
      </Button>
    </SettingRow>
  );
}

/** The HUD's size, and where the layout in use puts its panels: the live layout editor moves and resizes them */
function HudPlacementCard({ phone }: { phone: boolean }) {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.placement");
  const screen = useTranslations("settings.screen");
  // The layout chosen, and the Phone HUD a phone or the touch pads draw in its place
  const moved = layoutMoved(env.settings.hud.parts, env.settings.hud.preset) || layoutMoved(env.settings.hud.parts, PHONE_HUD_PARTS);
  return (
    <SettingsCard
      title={phone ? screen("touchHud") : tx("title")}
      description={phone ? HUD_TOUCH_NOTE : undefined}
      rows={[hudSize]}
      first={phone}
      extraReset={{
        changed: moved,
        reset: () =>
          env.update((s) => ({
            ...s,
            hud: { ...s.hud, parts: withLayoutParts(withLayoutParts(s.hud.parts, s.hud.preset, {}), PHONE_HUD_PARTS, {}) },
          })),
      }}
      resetWhat={tx("resetWhat")}
    >
      {env.onEditHudLayout ? (
        <SettingRow label={tx("edit")} hint={tx("editHint")}>
          <Button size="sm" variant="secondary" onClick={() => env.onEditHudLayout?.()}>
            {tx("editButton")}
          </Button>
        </SettingRow>
      ) : null}
    </SettingsCard>
  );
}

export const INSTRUMENT_ROWS = [mirror, radar, playerNames, mapMode, phoneMap, mfdAutoCollapse];
export const TIMING_ROWS = [deltaBar, lapSummary, towerGaps, splitGaps, hotLapTarget, boardWidget, inputTrace, engineeringTelemetry];
export const NOTICE_ROWS = [noticeSize, raceMessages, raceEventCards];
export const PRESENTATION_ROWS = [preRaceShow, fullPodium];

export function HudLayoutTab() {
  const phone = usePhoneLayout();
  const tx = useTranslations("settings.screen");
  return phone ? (
    <>
      <HudPlacementCard phone />
      <Disclosure moreLabel={tx("desktopLayouts")} lessLabel={tx("desktopLayouts")}>
        <HudLayoutCard phone />
      </Disclosure>
    </>
  ) : (
    <>
      <HudPlacementCard phone={false} />
      <HudLayoutCard phone={false} />
    </>
  );
}

export function HudInstrumentsTab() {
  const tx = useTranslations("settings.display.hud");
  const screen = useTranslations("settings.screen");
  const env = useSettingsEnv();
  return (
    <>
      <SettingsCard title={tx("title")} rows={INSTRUMENT_ROWS} first />
      <SettingsCard title={screen("timing")} rows={TIMING_ROWS} />
      {/* The GT-Like layout's own parts, while it is the layout */}
      {env.settings.hud.preset === "touring" ? (
        <SettingsCard title={tx("gtLikeTitle")} description={tx("gtLikeDescription")} rows={gtLikeRows} />
      ) : null}
      {/* The ACC-Like layout's own switches, while it is the one chosen */}
      <GtSimCard />
      {/* TinyPedal's modular widget switches, while it is the one chosen */}
      <TinyPedalCard />
    </>
  );
}

export function HudMessagesTab() {
  const tx = useTranslations("settings.screen");
  return (
    <>
      <SettingsCard title={raceMessages.label} rows={NOTICE_ROWS} first />
      <SettingsCard title={tx("presentation")} rows={PRESENTATION_ROWS} />
    </>
  );
}

export const CAMERA_ROWS = [defaultView, fieldOfView, headMovement, helmetCam, helmetCamStrength, haloPillar, wheelScreen];
export const SCREEN_ROWS = [screensMode, screenSize, screenDistance, screenBezel, sideAngle, eyeHeight];
export const UNIT_ROWS = [speedUnit, temperatureUnit, pressureUnit];

export function CameraTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.camera");
  const [asking, setAsking] = useState(false);
  const nudged = Object.keys(env.settings.cameraNudges).length > 0;
  const cameraKey = keyLabel(env.settings.keys.camera[0]);
  const freeCameraKey = env.settings.keys.freeCamera[0] ? keyLabel(env.settings.keys.freeCamera[0]) : null;
  const tvCameraKey = env.settings.keys.tvCamera[0] ? keyLabel(env.settings.keys.tvCamera[0]) : null;
  const cameraButton = padButtonLabel(env.settings.padButtons.camera);
  return (
    <>
      <SettingsCard title={tx("title")} rows={CAMERA_ROWS} first>
        <SettingRow label={tx("freeCamera")} hint={tx("freeCameraHint")}>
          {freeCameraKey ? <KeyCap>{freeCameraKey}</KeyCap> : <span className="lc-hint">{tx("freeCameraUnbound")}</span>}
        </SettingRow>
        <SettingRow label={tx("tvCamera")}>
          {tvCameraKey ? <KeyCap>{tvCameraKey}</KeyCap> : <span className="lc-hint">{tx("tvCameraUnbound")}</span>}
        </SettingRow>
        <SettingRow
          label={tx("adjustSeat")}
          hint={tx("adjustSeatHint", { key: cameraKey, button: cameraButton })}
          disabled={!env.onOpenSeatPanel}
          disabledReason={tx("adjustSeatOff", { key: cameraKey, button: cameraButton })}
        >
          <Button
            size="sm"
            variant="secondary"
            disabledReason={env.onOpenSeatPanel ? undefined : tx("adjustSeatOff", { key: cameraKey, button: cameraButton })}
            onClick={() => env.onOpenSeatPanel?.()}
          >
            {tx("adjust")}
          </Button>
        </SettingRow>
        <SettingRow
          label={tx("resetSeats")}
          disabled={!nudged}
          disabledReason={tx("resetSeatsOff")}
        >
          <Button size="sm" variant="danger" disabledReason={nudged ? undefined : tx("resetSeatsOff")} onClick={() => setAsking(true)}>
            {tx("resetSeatsButton")}
          </Button>
        </SettingRow>
        <ConfirmDialog
          open={asking}
          title={tx("resetSeatsTitle")}
          confirmLabel={tx("resetSeatsConfirm")}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            env.update((s) => ({ ...s, cameraNudges: {} }));
            setAsking(false);
          }}
        >
          {tx("resetSeatsBody")}
        </ConfirmDialog>
      </SettingsCard>
      <SettingsCard title={tx("speedTitle")} description={tx("speedDescription")} rows={cameraFeelRows} />
    </>
  );
}

/** The window's size, kept current (the screens' shape comes from it) */
function useWindowShape(): { w: number; h: number } {
  const [shape, setShape] = useState(() =>
    typeof window === "undefined" ? { w: 1920, h: 1080 } : { w: window.innerWidth, h: window.innerHeight }
  );
  React.useEffect(() => {
    const read = () => setShape({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return shape;
}

/**
 * One screen or three: the screens' size, distance, frames and angle (what the views are drawn from), a drawing of
 * them from above with the field of view they give, and the view settings that go with three screens
 */
export function ScreensTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.screens");
  const shape = useWindowShape();
  const screens = env.settings.screens;
  const triple = screens.mode === "triple";
  // Read after a resize too: one screen's shape is the window's, or a third of it
  void shape;
  const aspect = screenAspectNow(screens.mode);
  const rig = screenRig(screens, aspect);
  const trueFovDeg = physicalVerticalFovDeg(rig);
  const total = triple ? totalHorizontalFovDeg(tripleViews(rig, { x: 0, y: rig.eyeHeight, distance: rig.distance })) : null;
  // Three chosen on a window one screen wide draws one view (the notice says why); one chosen on a window the shape of
  // three suggests three
  const notice = triple && !tripleFits(shape.w, shape.h) ? tx("notWide") : !triple && looksLikeTriple(shape.w, shape.h) ? tx("looksTriple") : null;
  const fovNow = Math.round(env.settings.cockpitFovDeg ?? env.carFovDeg ?? 60);
  const fovTarget = Math.round(clampFov(trueFovDeg));
  const cm = (m: number) => (m * 100).toFixed(1);
  return (
    <>
      <SettingsCard
        title={tx("title")}
        rows={SCREEN_ROWS}
        first
        before={
          // Always in the page (empty, it takes no room), so a notice that appears with a resize is read out
          <StatusBanner tone={triple ? "warn" : "info"} emptyClassName="sr-only">
            {notice}
          </StatusBanner>
        }
      >
        <div className="flex flex-col gap-3 px-1 pt-1">
          <ScreensDiagram screens={screens} aspect={aspect} label={tx("diagramLabel")} />
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-lc-ui-sm text-lc-slate tabular-nums">
            <li>{tx("picture", { width: cm(rig.w), height: cm(rig.h) })}</li>
            <li>{tx("trueFov", { degrees: trueFovDeg.toFixed(1) })}</li>
            {total !== null ? <li>{tx("total", { degrees: Math.round(total) })}</li> : null}
          </ul>
        </div>
        {!triple ? (
          <SettingRow label={tx("trueFov", { degrees: fovTarget })} hint={`${tx("useFovHint")} · ${tx("fovNow", { degrees: fovNow })}`}>
            <Button
              size="sm"
              variant="secondary"
              disabled={fovNow === fovTarget}
              onClick={() => env.update((s) => ({ ...s, cockpitFovDeg: fovTarget }))}
            >
              {tx("useFov", { degrees: fovTarget })}
            </Button>
          </SettingRow>
        ) : null}
      </SettingsCard>
      <SettingsCard title={tx("viewTitle")} rows={[trueFov, sideScale]} />
    </>
  );
}

export function InterfaceTab() {
  const tx = useTranslations("settings.display.interface");
  return (
    <>
      <SettingsCard title={tx("language")} rows={[language]} first />
      <SettingsCard title={tx("units")} rows={UNIT_ROWS} />
      <SettingsCard title={tx("sizeColour")} rows={[uiScale, palette]} />
    </>
  );
}
