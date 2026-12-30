"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import type { InputDevice } from "@/lib/input/device-input";
import { isLikelyWheel, padDisplayName } from "@/lib/input/device-input";
import { keyLabel, padSteerAxis, pedalStick, type PadPedalSource } from "@/lib/input/bindings";
import { requestTiltPermission } from "@/lib/input/touch-input";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { Button, OptionTile, OptionTileGroup } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { KeyCap, PadGlyph, type ArrowKey, type PadButtonName } from "@/components/ui/prompts";
import { cx } from "@/components/ui/styles";
import { useSettingsEnv } from "@/components/settings/env";
import { SettingsCard } from "@/components/settings/fields";
import { KeyboardArt, PhoneArt, PictureGround, WheelArt } from "../art/pictures";
import { useGamepads, type PadState } from "../useMenuNav";
import { PadArt } from "../art/PadArt";
import { PAD_GLYPHS, PadMap } from "./PadMap";
import { padFamilyOf, useInputMode } from "../input-mode";
import { StatusPill } from "./setup-ui";
import styles from "./DeviceStep.module.css";

type Choice = InputDevice | "touch" | "tilt" | "tiltAuto";

interface DeviceChoice {
  id: Choice;
  title: string;
  detail: string;
}

export const DEVICES: readonly DeviceChoice[] = [
  {
    id: "keyboard",
    get title() { return t("setup.device.keyboard"); },
    get detail() { return t("setup.device.keyboardDetail"); },
  },
  {
    id: "controller",
    get title() { return t("setup.device.controller"); },
    get detail() { return t("setup.device.controllerDetail"); },
  },
  {
    id: "wheel",
    get title() { return t("setup.device.wheel"); },
    get detail() { return t("setup.device.wheelDetail"); },
  },
];

/**
 * On a touch screen, ahead of the rest: the on-screen controls, steered by tilting the device with the car's auto
 * pedals (the easiest, as mobile racers start you), with the slider, or by tilting with the pedals
 */
const TOUCH_CHOICES: readonly DeviceChoice[] = [
  {
    id: "tiltAuto",
    get title() { return t("setup.device.tiltAuto"); },
    get detail() { return t("setup.device.tiltAutoDetail"); },
  },
  {
    id: "touch",
    get title() { return t("setup.device.touch"); },
    get detail() { return t("setup.device.touchDetail"); },
  },
  {
    id: "tilt",
    get title() { return t("setup.device.tilt"); },
    get detail() { return t("setup.device.tiltDetail"); },
  },
];

/** The device a connected pad or wheel suggests */
export const detectedDevice = (pads: readonly Gamepad[] | readonly { id: string; axes: readonly number[] }[]): InputDevice | null =>
  pads.length ? ((pads as readonly Gamepad[]).some(isLikelyWheel) ? "wheel" : "controller") : null;

/** The connected controller, if any, and whose buttons to draw: its own, or those of the last one used */
function useShownPad(pads: readonly PadState[]) {
  const { family } = useInputMode();
  const pad = pads.find((p) => p.mapping === "standard" && !isLikelyWheel(p));
  return { pad, family: pad ? padFamilyOf(pad.id) : family };
}

/** A device's picture, what drives on it lit: the keys, or the controller's stick and pedals (live with a connected one) */
function DevicePicture({ id, pads }: { id: Choice; pads: readonly PadState[] }) {
  const { settings } = useSettingsEnv();
  const { pad, family } = useShownPad(pads);
  if (id === "keyboard") return <KeyboardArt keys={settings.keys} />;
  if (id === "wheel") return <WheelArt />;
  if (id === "controller") {
    const { padTuning } = settings;
    // A stick is drawn as its click button: 10 the left, 11 the right
    const stick = (right: boolean) => (right ? 11 : 10);
    const drives = new Set([padTuning.pedalSources.throttle, padTuning.pedalSources.brake].flatMap((s) => (!s ? [] : s.kind === "button" ? [s.button] : [stick(pedalStick(s) === "right")])));
    if (!padTuning.phoneTilt) drives.add(stick(padSteerAxis(padTuning.steerStick) === 2));
    return (
      <PictureGround>
        <PadArt
          family={family}
          look={(b) => (pad?.buttons[b]?.pressed ? "pressed" : drives.has(b) ? "drives" : "rest")}
          axes={pad?.axes ?? []}
          className="h-full"
        />
      </PictureGround>
    );
  }
  return <PhoneArt tilt={id !== "touch"} pedals={id !== "tiltAuto"} />;
}

const ARROWS: Record<string, ArrowKey> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const Keys = ({ codes }: { codes: readonly (string | undefined)[] }) =>
  codes.map((code, i) => (code && ARROWS[code] ? <KeyCap key={i} arrow={ARROWS[code]} /> : <KeyCap key={i}>{keyLabel(code)}</KeyCap>));

/** The glyph of what works a pedal on the controller */
const pedalGlyph = (source: PadPedalSource | null): PadButtonName | null => {
  if (!source) return null;
  if (source.kind === "button") return PAD_GLYPHS[source.button] ?? null;
  if (source.kind === "stick") return pedalStick(source) === "right" ? "rs" : "ls";
  return `${source.axis < 2 ? "ls" : "rs"}-${source.axis % 2 === 1 ? "vertical" : "horizontal"}`;
};

/** What steers, drives and brakes on a device as it is set up now: the foot of its card */
function DeviceControls({ id, pads }: { id: InputDevice; pads: readonly PadState[] }) {
  // Key names as printed on this keyboard, re-read when the layout is known
  useKeyLayout();
  const { settings } = useSettingsEnv();
  const { family } = useShownPad(pads);
  const tx = useTranslations("setup.inputCheck");
  const txWheel = useTranslations("setup.wheel");
  const txDevice = useTranslations("setup.device");
  const txWizard = useTranslations("menu.wizard");
  const { keys, padTuning, wheel } = settings;
  const glyph = (button: PadButtonName | null) => (button ? <PadGlyph button={button} family={family} /> : keyLabel(undefined));
  const calibrated = (axis: unknown) =>
    axis ? <Icon name="check" size="sm" label={txWizard("stepDone")} className="text-lc-chalk" /> : <span className="text-lc-slate">{txWheel("notCalibrated")}</span>;
  const rows: [string, React.ReactNode][] =
    id === "keyboard"
      ? [
          [tx("steer"), <Keys key="s" codes={[keys.steerLeft[0], keys.steerRight[0]]} />],
          [tx("throttle"), <Keys key="t" codes={[keys.throttle[0]]} />],
          [tx("brake"), <Keys key="b" codes={[keys.brake[0]]} />],
        ]
      : id === "controller"
        ? [
            [tx("steer"), padTuning.phoneTilt ? txDevice("tilt") : glyph(padSteerAxis(padTuning.steerStick) === 2 ? "rs" : "ls")],
            [tx("throttle"), glyph(pedalGlyph(padTuning.pedalSources.throttle))],
            [tx("brake"), glyph(pedalGlyph(padTuning.pedalSources.brake))],
          ]
        : [
            [tx("steer"), calibrated(wheel.steer)],
            [tx("throttle"), calibrated(wheel.throttle)],
            [tx("brake"), calibrated(wheel.brake)],
          ];
  return (
    <span className="flex flex-col gap-1.5">
      {rows.map(([label, value]) => (
        <span key={label} className="flex min-h-6 items-center justify-between gap-3 text-lc-ui-sm text-lc-fog">
          <span>{label}</span>
          <span className="flex shrink-0 items-center gap-1">{value}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * The device tiles: picking one is the choice, the cursor passing over them changes nothing. `lead` is the setup's own
 * screen of them, with what steers and drives on each
 */
export function DeviceTiles({
  choices,
  value,
  pads,
  onPick,
  first,
  lead,
}: {
  choices: readonly DeviceChoice[];
  value: Choice;
  pads: readonly PadState[];
  onPick: (choice: Choice) => void;
  first?: boolean;
  lead?: boolean;
}) {
  // The tiles' titles are getters: this also draws them again when the language changes
  const tx = useTranslations("setup.device");
  const detected = detectedDevice(pads);
  const name = pads.length ? padDisplayName((pads.find(isLikelyWheel) ?? pads[0]).id) : null;
  return (
    <OptionTileGroup aria-label={tx("tiles")} columns={3} className={cx(styles.choices, lead ? "gap-3.5 phone:gap-2" : undefined)}>
      {choices.map((d) => (
        <OptionTile
          key={d.id}
          checked={value === d.id}
          onSelect={() => onPick(d.id)}
          navDefault={first && value === d.id}
          picture={<DevicePicture id={d.id} pads={pads} />}
          pictureSize={lead ? "lg" : "md"}
          title={
            <span className="flex flex-wrap items-center gap-2">
              {d.title}
              {detected === d.id ? (
                <Badge tone="good" size="sm" dot>
                  {tx("connected")}
                </Badge>
              ) : null}
            </span>
          }
          description={detected === d.id && lead ? name : d.detail}
          foot={lead && (d.id === "keyboard" || d.id === "controller" || d.id === "wheel") ? <DeviceControls id={d.id} pads={pads} /> : undefined}
        />
      ))}
    </OptionTileGroup>
  );
}

/** Every controller and wheel the browser can see, with the button map of a standard controller */
export function ConnectedDevicesCard() {
  const { settings } = useSettingsEnv();
  const tx = useTranslations("setup.connectedDevices");
  const pads = useGamepads();
  // The controller whose button map is open (by pad id), if any
  const [mapFor, setMapFor] = useState<string | null>(null);
  return (
    <SettingsCard title={tx("title")} description={pads.length === 0 ? tx("wake") : undefined}>
      {pads.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {pads.map((p) => {
            // Only a standard-layout pad has a known button map
            const mappable = p.mapping === "standard" && !isLikelyWheel(p);
            const open = mappable && mapFor === p.id;
            return (
              <li key={`${p.index}-${p.id}`} className="flex flex-col gap-3 rounded-lc-row border border-lc-line bg-lc-well px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Badge tone="good" dot size="sm">
                      {isLikelyWheel(p) ? tx("wheel") : tx("controller")}
                    </Badge>
                    <span className="lc-row-label min-w-0 [overflow-wrap:anywhere]">{padDisplayName(p.id)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="lc-mono text-lc-caption text-lc-slate">
                      {tx("axesButtons", { axes: p.axes.length, buttons: p.buttons.length })}
                    </span>
                    {mappable ? (
                      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setMapFor(open ? null : p.id)}>
                        {open ? tx("hideMap") : tx("buttonMap")}
                      </Button>
                    ) : null}
                  </span>
                </div>
                {open ? <PadMap family={padFamilyOf(p.id)} bindings={settings.padButtons} pedalSources={settings.padTuning.pedalSources} steerStick={settings.padTuning.phoneTilt ? null : settings.padTuning.steerStick} pad={p} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </SettingsCard>
  );
}

/** The touch choice, where the screen is one (null elsewhere): owned by the wizard, which skips the key setup for it */
export interface TouchPick {
  picked: boolean;
  onPick: (picked: boolean) => void;
}

/** First-run setup's first step: how the player drives. A connected controller or wheel is detected and preselected. */
export const DeviceStep: React.FC<{
  /** Set once the player picks a device; owned by the wizard, so it survives this step unmounting (Next, Back) */
  pickedRef: React.MutableRefObject<boolean>;
  touch: TouchPick | null;
}> = ({ pickedRef, touch }) => {
  const { settings, update } = useSettingsEnv();
  const txDevices = useTranslations("setup.connectedDevices");
  const pads = useGamepads();
  const detected = detectedDevice(pads);

  // Preselect what is plugged in, until the player picks something themselves (first run only: in Settings the
  // device is the player's explicit choice)
  useEffect(() => {
    if (!pickedRef.current && detected && (detected !== settings.device || touch?.picked)) {
      touch?.onPick(false);
      update((s) => ({ ...s, device: detected }));
    }
  }, [detected, settings.device, update, touch, pickedRef]);

  const pick = (choice: Choice) => {
    pickedRef.current = true;
    if (choice === "touch" || choice === "tilt" || choice === "tiltAuto") {
      const tiltSteer = choice !== "touch";
      // Auto accelerate and auto brake come with the easiest style only; the other two drive with the pedals
      const autoPedals = choice === "tiltAuto";
      // iOS asks before it sends tilt, and only from inside a tap: asked here, the prompt comes with the choice
      // Refused: the choice goes back to the on-screen pads, so the drive doesn't start on a tilt it will never get
      if (tiltSteer)
        void requestTiltPermission().then((ok) => {
          if (!ok) update((s) => ({ ...s, touch: { ...s.touch, tiltSteer: false, autoThrottle: false, autoBrake: "off" } }));
        });
      touch?.onPick(true);
      update((s) => ({
        ...s,
        touch: {
          ...s.touch,
          mode: s.touch.mode === "off" ? "auto" : s.touch.mode,
          tiltSteer,
          autoThrottle: autoPedals,
          autoBrake: autoPedals ? "high" : "off",
        },
      }));
      return;
    }
    touch?.onPick(false);
    update((s) => ({ ...s, device: choice }));
  };
  // Browsers only send tilt to a secure page (https, or localhost): over plain http on the LAN it never arrives
  const [tiltAvailable] = useState(
    () => typeof window !== "undefined" && window.isSecureContext !== false && "DeviceOrientationEvent" in window,
  );
  const activeChoice: Choice = touch?.picked
    ? settings.touch.tiltSteer && tiltAvailable
      ? settings.touch.autoThrottle
        ? "tiltAuto"
        : "tilt"
      : "touch"
    : settings.device;
  const choices = touch ? [...TOUCH_CHOICES.filter((c) => c.id === "touch" || tiltAvailable), ...DEVICES] : DEVICES;

  return (
    <div className="flex flex-col gap-3.5">
      <DeviceTiles choices={choices} value={activeChoice} pads={pads} onPick={pick} first lead />
      {/* The connected one shows on its card. Driving by touch, the call to press a pad's button is noise */}
      {touch?.picked || pads.length > 0 ? null : <StatusPill>{txDevices("wake")}</StatusPill>}
    </div>
  );
};
