"use client";

import React, { useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import {
  activePadSteerStick,
  anyDirectionSource,
  clearPadButton,
  freePedalButtons,
  matchPadLayout,
  matchPedalSet,
  PAD_ACTIONS,
  PAD_BRAKE_BUTTON,
  offeredPadLayouts,
  PAD_LAYOUTS,
  PAD_PEDAL_LABELS,
  PAD_PEDALS,
  PAD_THROTTLE_BUTTON,
  padButtonLabel,
  padSteerAxis,
  pedalOnButton,
  pedalsMovedForStick,
  pedalSourceText,
  pedalStick,
  pedalStickClicks,
  rebindPadButton,
  rebindPadPedal,
  samePedalSource,
  withPedalSet,
  type PadAction,
  type PadLayout,
  type PadPedal,
  type PadPedalSet,
  type PadPedalSource,
  type PadPedalSources,
  type RebindPadPedalResult,
} from "@/lib/input/bindings";
import { quickMenuButton } from "@/lib/quick-menu/pad";
import { padButtonIsGearForNeutral } from "@/lib/input/wheel-setup";
import { connectedPads, PAD_SENSITIVITY, padDisplayName, padPedals, type PadSensitivity } from "@/lib/input/device-input";
import { padBrakePedal } from "@/lib/input/pad-brake";
import { v4BrakeTrial } from "@/lib/input/v4-brake-trial";
import { Button, Disclosure, IconButton, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { Badge } from "@/components/ui/Badge";
import { useSettingsEnv } from "@/components/settings/env";
import { choice, SettingsCard, type RowDef } from "@/components/settings/fields";
import {
  aidsInGrips,
  controllerFineTuning,
  freeLookRows,
  gamepadEvents,
  steerStick,
  tiltSteersOff,
  triggerRumble,
  triggerSlip,
  vibration,
  vibrationKinds,
} from "@/components/settings/defs";
import { DEFAULT_PLAYER_SETTINGS, type DualSenseSettings } from "@/lib/settings/player-settings";
import { dualSenseHid } from "@/lib/input/webhid-dualsense";
import { useGamepads } from "../useMenuNav";
import { CAPTURE_TIMEOUT_S, useButtonCapture, usePedalCapture } from "./button-capture";
import { padButtonName, padFamilyOf, useInputMode } from "../input-mode";
import { PedalCurveBars, StickCurve } from "./TuningSlider";
import { PAD_GLYPHS, PadMap } from "./PadMap";
import { BUTTON_GRID, ESSENTIAL_BUTTONS, LISTENING, LISTENING_ROW, StatusPill, TrackMeter } from "./setup-ui";
import { DualSenseCard, testDualSenseRumble } from "./DualSenseCard";
import { GyroSteeringCard, useGyroLive } from "./GyroSteeringCard";
import { PhoneTiltCard } from "./PhoneTiltCard";
import { combineStickAndGyro } from "@/lib/input/gyro-steer";
import { gyroSource, isGyroPadId } from "@/lib/input/gyro-source";

/** Standard-mapping buttons 0..11 as the glyphs name them */
const GLYPH = PAD_GLYPHS;

type VibratingPad = Gamepad & {
  vibrationActuator?: { playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> } | null;
};

/** A short buzz through every pad; a paired DualSense plays its own test (left grip, right, both) */
function testRumble(dualSense: DualSenseSettings) {
  if (dualSenseHid.connected()) testDualSenseRumble(dualSense);
  for (const pad of connectedPads() as VibratingPad[]) {
    if (dualSenseHid.ownsPad(pad.id)) continue;
    try {
      void pad.vibrationActuator
        ?.playEffect?.("dual-rumble", { startDelay: 0, duration: 450, weakMagnitude: 0.6, strongMagnitude: 0.9 })
        ?.catch(() => {});
    } catch {
      // No rumble on this pad
    }
  }
}

/** The controller in use, live: the stick and the pedals (triggers or right stick) as the game reads them */
export function InputCheckCard() {
  const { settings } = useSettingsEnv();
  const tx = useTranslations("setup.inputCheck");
  const pads = useGamepads();
  const pad = pads.find((p) => p.mapping === "standard") ?? null;
  const pedals = pad ? padPedals(pad, settings.padTuning) : null;
  // With gyro steering on, the steer bar is the stick and the tilt together, as the car gets them
  const d = settings.dualSense;
  const gyro = useGyroLive(Boolean(pad && isGyroPadId(pad.id)) && d.gyroSteer && gyroSource.connected(), d.gyroLockDeg, d.gyroSensitivity, pad?.id);
  const steer = combineStickAndGyro(pad?.axes[padSteerAxis(settings.padTuning.steerStick)] ?? 0, gyro?.steer);
  return (
    <SettingsCard title={tx("title")} description={pad ? undefined : tx("noController")}>
      {pad ? (
        <div className="flex flex-col gap-3 py-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone="good" dot>
              {tx("connected")}
            </Badge>
            <span className="lc-body min-w-0 [overflow-wrap:anywhere]">{padDisplayName(pad.id)}</span>
          </span>
          <TrackMeter label={tx("steer")} value={steer} color="var(--color-lc-info)" centered />
          <TrackMeter label={tx("throttle")} value={pedals?.throttle ?? 0} color="var(--lc-sem-throttle)" />
          <TrackMeter label={tx("brake")} value={pedals?.brake ?? 0} color="var(--lc-sem-brake)" />
          {settings.padTuning.pedalSources.clutch ? (
            <TrackMeter label={tx("clutch")} value={pedals?.clutch ?? 0} color="var(--color-lc-azure)" />
          ) : null}
        </div>
      ) : null}
    </SettingsCard>
  );
}

/** The steering feel (Smooth, Default, Sharp): tiles here, a compact row in the pause menu's quick settings */
export const steeringFeel = (label: string): RowDef => choice("tiles", {
  id: "padSensitivity",
  label,
  // The feels set the stick's speed and dead zone, which the phone's tilt goes round
  off: tiltSteersOff,
  // Read when drawn, so the feels' names are in the current language
  options: () =>
    (Object.keys(PAD_SENSITIVITY) as PadSensitivity[]).map((id) => ({
      id,
      label: PAD_SENSITIVITY[id].label,
      detail: PAD_SENSITIVITY[id].detail,
    })),
  read: (env) => env.settings.padSensitivity,
  // A feel sets the steering speed and dead zone it stands for
  write: (env, id) => {
    const feel = PAD_SENSITIVITY[id as PadSensitivity];
    env.update((s) => ({
      ...s,
      padSensitivity: id as PadSensitivity,
      padTuning: { ...s.padTuning, steeringRate: feel.steeringRate, deadzone: feel.deadzone },
    }));
  },
  initial: () => DEFAULT_PLAYER_SETTINGS.padSensitivity,
});

export function SteeringFeelCard({ first }: { first?: boolean }) {
  const { settings } = useSettingsEnv();
  const tx = useTranslations("setup.steeringFeel");
  const feel = useMemo(() => steeringFeel(tx("feel")), [tx]);
  return (
    <SettingsCard title={tx("title")} rows={[feel, steerStick, vibration]} first={first}>
      <SettingRow label={tx("testVibration")} hint={tx("testVibrationHint")}>
        <Button size="sm" variant="secondary" onClick={() => testRumble(settings.dualSense)}>
          {tx("test")}
        </Button>
      </SettingRow>
    </SettingsCard>
  );
}

/** What the vibration is for, a switch for each kind (not in first-run setup) */
export function VibrationKindsCard() {
  const tx = useTranslations("setup.vibrationKinds");
  return <SettingsCard title={tx("title")} rows={[...vibrationKinds, aidsInGrips]} />;
}

type CaptureTarget = { kind: "action"; action: PadAction } | { kind: "pedal"; pedal: PadPedal } | null;

/**
 * Button layout and the action on every button: press a slot, then the controller button or stick. `essentials`
 * (first-run setup) opens on the drawn controller and lists the buttons a newcomer needs
 */
export function ControllerButtonsCard({ first, essentials }: { first?: boolean; essentials?: boolean }) {
  const { settings, update } = useSettingsEnv();
  const tx = useTranslations("setup.padButtons");
  const pads = useGamepads();
  const { family } = useInputMode();
  const pad = pads.find((p) => p.mapping === "standard") ?? null;
  const shownFamily = pad ? padFamilyOf(pad.id) : family;
  /** The action or pedal waiting for an input */
  const [capturing, setCapturing] = useState<CaptureTarget>(null);
  /** A pedal's button pressed while capturing a button action: it stays that pedal, and the capture keeps listening */
  const [refused, setRefused] = useState<number | null>(null);
  /** A gear button pressed while binding Neutral: it stays on its gear (both together are Neutral already) */
  const [gearRefused, setGearRefused] = useState<number | null>(null);
  /** A stick or button refused while capturing a pedal (steering stick, or throttle/brake when binding clutch) */
  const [pedalRefused, setPedalRefused] = useState<Exclude<RebindPadPedalResult, { kind: "bound" }> | null>(null);
  /** Pedals the last binding moved (or took off) because one stick can't hold them and the one bound */
  const [moved, setMoved] = useState<{ pedals: PadPedal[]; after: PadPedalSources } | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const showMap = !essentials && mapOpen;
  const sources = settings.padTuning.pedalSources;
  // The stick pedals are on the stick that doesn't steer (#342); with phone tilt steering, both sticks are free
  const steer = settings.padTuning.steerStick;
  const phoneTiltOn = settings.padTuning.phoneTilt;
  const activeSteer = activePadSteerStick(steer, { phoneTilt: phoneTiltOn });
  const steerRight = steer === "right";
  const pedalSet = matchPedalSet(sources, steer);

  const capture = React.useCallback((target: CaptureTarget) => {
    setRefused(null);
    setGearRefused(null);
    setPedalRefused(null);
    setMoved(null);
    setCapturing(target);
  }, []);
  const onActionButton = React.useCallback(
    (button: number) => {
      if (capturing?.kind !== "action") return;
      const pedal = pedalOnButton(sources, button);
      if (pedal !== null) {
        setRefused(button);
        return;
      }
      if (padButtonIsGearForNeutral(capturing.action, button, settings.padButtons)) {
        setGearRefused(button);
        return;
      }
      update((s) => ({ ...s, padButtons: rebindPadButton(s.padButtons, capturing.action, button) }));
      capture(null);
    },
    [capturing, sources, update, capture, settings.padButtons],
  );
  const bindPedal = React.useCallback(
    (pedal: PadPedal, source: PadPedalSource) => {
      const result = rebindPadPedal(sources, settings.padButtons, pedal, source, activeSteer);
      if (result.kind !== "bound") {
        setPedalRefused(result);
        return;
      }
      update((s) => {
        const again = rebindPadPedal(
          s.padTuning.pedalSources,
          s.padButtons,
          pedal,
          source,
          activePadSteerStick(s.padTuning.steerStick, { phoneTilt: s.padTuning.phoneTilt }),
        );
        return again.kind === "bound"
          ? { ...s, padButtons: again.padButtons, padTuning: { ...s.padTuning, pedalSources: again.pedalSources } }
          : s;
      });
      capture(null);
      setMoved({ pedals: pedalsMovedForStick(sources, result.pedalSources, pedal), after: result.pedalSources });
    },
    [sources, settings.padButtons, activeSteer, update, capture],
  );
  const onPedalSource = React.useCallback(
    (source: PadPedalSource) => {
      if (capturing?.kind === "pedal") bindPedal(capturing.pedal, source);
    },
    [capturing, bindPedal],
  );
  const refusedPedal = refused === null ? null : pedalOnButton(sources, refused);
  const clutchListening = capturing?.kind === "pedal" && capturing.pedal === "clutch";
  // What the pedal that listens is waiting for, or why the input it just saw was turned down
  const pedalCaptureText =
    pedalRefused?.kind === "steerStick"
      ? tx(pedalRefused.stick === "right" ? "refusedSteerRight" : "refusedSteerLeft")
      : pedalRefused?.kind === "pedal"
        ? tx("refusedPedal", { pedal: pedalRefused.pedal })
        : tx("capturingPedal", { seconds: CAPTURE_TIMEOUT_S });
  const onCancel = React.useCallback(() => capture(null), [capture]);
  useButtonCapture(capturing?.kind === "action" ? capturing.action : null, (b) => onActionButton(b.button), onCancel, { standardOnly: true });
  usePedalCapture(capturing?.kind === "pedal" ? capturing.pedal : null, onPedalSource, onCancel);

  const name = (button: number | null) => padButtonName(button, shownFamily);
  const pedalChipLabel = (source: PadPedalSource | null): string => {
    if (!source) return tx("add");
    if (source.kind === "button") return source.button < GLYPH.length ? name(source.button) : padButtonLabel(source.button);
    const label = pedalSourceText(source);
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  const movedText = (pedal: PadPedal): string | undefined => {
    // Said only while the pedals are still as that binding left them
    if (!moved?.pedals.includes(pedal) || !PAD_PEDALS.every((p) => samePedalSource(sources[p], moved.after[p]))) return undefined;
    const source = sources[pedal];
    return source ? tx("pedalMoved", { pedal, source: pedalChipLabel(source) }) : tx("clutchTakenOff");
  };
  // Under a pedal that is on a stick (not the steering one): the whole stick, or one way of it
  const anyDirectionRow = (pedal: PadPedal) => {
    const source = sources[pedal];
    const stick = pedalStick(source);
    if (stick === null || stick === activeSteer) return null;
    // A clutch can't take a whole stick the throttle or the brake is on
    const whole = anyDirectionSource(pedal, source, true);
    const taken = whole ? rebindPadPedal(sources, settings.padButtons, pedal, whole, activeSteer) : null;
    return (
      <SettingRow
        label={tx("anyDirection", { pedal })}
        hint={tx("anyDirectionHint")}
        disabled={taken?.kind === "pedal"}
        disabledReason={taken?.kind === "pedal" ? tx("refusedPedal", { pedal: taken.pedal }) : undefined}
      >
        <Toggle
          checked={source?.kind === "stick"}
          onChange={(on) => {
            const next = anyDirectionSource(pedal, source, on);
            if (next) bindPedal(pedal, next);
          }}
        />
      </SettingRow>
    );
  };
  // Gears with no button (the pedals moved back onto the triggers they shifted on, say): the manual box can't shift
  const noGearUp = settings.padButtons.shiftUp === null;
  const noGearDown = settings.padButtons.shiftDown === null;
  const gearHint =
    noGearUp && noGearDown ? tx("noGears") : noGearUp ? tx("noGearUp") : noGearDown ? tx("noGearDown") : undefined;
  const onLayout = matchPadLayout(settings.padButtons, sources, steer);
  const layout: RowDef = choice("tiles", {
    id: "padLayout",
    label: tx("layout"),
    columns: 2,
    hint: () =>
      gearHint ??
      (onLayout === null ? tx("customLayout") : undefined),
    options: offeredPadLayouts(onLayout).map((id) => {
      const { buttons: b, pedals: p } = PAD_LAYOUTS[id];
      const gears = { up: name(b.shiftUp), down: name(b.shiftDown) };
      return {
        id,
        label: PAD_LAYOUTS[id].label,
        detail:
          p === "stick"
            ? tx(steerRight ? "layoutLeftStickPedals" : "layoutStickPedals", gears)
            : tx("layoutTriggerPedals", { ...gears, boost: name(b.boost) }),
      };
    }),
    read: (env) => matchPadLayout(env.settings.padButtons, env.settings.padTuning.pedalSources, env.settings.padTuning.steerStick) ?? "custom",
    write: (env, id) => {
      const picked = PAD_LAYOUTS[id as PadLayout];
      env.update((s) => {
        const pedalSources = withPedalSet(s.padTuning.pedalSources, picked.pedals, s.padTuning.steerStick);
        // Another pedal on a button the layout uses (a clutch) keeps it: the action there lets go
        return { ...s, padButtons: freePedalButtons({ ...picked.buttons }, pedalSources), padTuning: { ...s.padTuning, pedalSources } };
      });
    },
    initial: () => "gt",
  });
  // A pedal stick's click is under the pedal thumb: say what it still does there
  const clickHint = pedalStickClicks(sources)
    .map((click) => {
      const action = PAD_ACTIONS.find((a) => settings.padButtons[a.id] === click)?.label;
      return action ? tx("stickClick", { button: name(click), action }) : null;
    })
    .find((h) => h !== null);
  const pedalRow: RowDef = choice("tiles", {
    id: "padPedals",
    label: tx("pedals"),
    columns: 2,
    hint: () => clickHint ?? undefined,
    options: [
      { id: "triggers", label: tx("triggers"), detail: tx("triggersDetail", { throttle: name(PAD_THROTTLE_BUTTON), brake: name(PAD_BRAKE_BUTTON) }) },
      {
        id: "stick",
        label: steerRight ? tx("leftStick") : tx("rightStick"),
        detail: tx("rightStickDetail", { throttle: name(PAD_THROTTLE_BUTTON), brake: name(PAD_BRAKE_BUTTON) }),
      },
    ],
    read: (env) => matchPedalSet(env.settings.padTuning.pedalSources, env.settings.padTuning.steerStick) ?? "custom",
    // Back on the triggers, whatever was bound to them lets go: RT would shift up every time it was pressed
    write: (env, id) =>
      env.update((s) => {
        const pedalSources = withPedalSet(s.padTuning.pedalSources, id as PadPedalSet, s.padTuning.steerStick);
        return { ...s, padButtons: freePedalButtons(s.padButtons, pedalSources), padTuning: { ...s.padTuning, pedalSources } };
      }),
    initial: () => matchPedalSet(DEFAULT_PLAYER_SETTINGS.padTuning.pedalSources) ?? "triggers",
  });

  const actionRow = ({ id, label }: (typeof PAD_ACTIONS)[number]) => {
    const listening = capturing?.kind === "action" && capturing.action === id;
    const button = settings.padButtons[id];
    const bound = button !== null && button !== undefined;
    // Free roam's menu opens with a button left over where none is set for it
    const chosen = !bound && id === "quickMenu" ? quickMenuButton(settings.padButtons, sources) : null;
    const buttonText = bound ? (button < GLYPH.length ? name(button) : padButtonLabel(button)) : chosen !== null ? tx("automatic", { button: name(chosen) }) : null;
    return (
      <SettingRow key={id} label={label} className={listening ? LISTENING_ROW : undefined}>
        <Button
          size="sm"
          variant={listening ? "primary" : "secondary"}
          className={listening ? `min-w-28 ${LISTENING}` : "min-w-28"}
          aria-label={
            listening
              ? tx("pressFor", { action: label })
              : bound
                ? tx("boundAria", { action: label, button: name(button) })
                : buttonText !== null
                  ? tx("boundAria", { action: label, button: buttonText })
                  : tx("unboundAria", { action: label })
          }
          onClick={() => capture(listening ? null : { kind: "action", action: id })}
        >
          {listening ? tx("pressButton") : buttonText ?? tx("add")}
        </Button>
        {bound && !listening ? (
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={tx("unbind", { button: buttonText ?? name(button), action: label })}
            icon={<Icon name="close" />}
            onClick={() => update((s) => ({ ...s, padButtons: clearPadButton(s.padButtons, id) }))}
          />
        ) : null}
      </SettingRow>
    );
  };
  const map = (
    <div className="rounded-lc-row border border-lc-line bg-lc-well p-3">
      <PadMap family={shownFamily} bindings={settings.padButtons} pedalSources={sources} steerStick={phoneTiltOn ? null : steer} pad={pad} />
    </div>
  );

  return (
    <SettingsCard
      title={tx("title")}
      first={first}
      before={essentials ? map : undefined}
      description={
        phoneTiltOn
          ? tx("descriptionPhoneTilt")
          : pedalSet === "stick"
            ? tx(steerRight ? "descriptionStickRight" : "descriptionStick")
            : pedalSet === "triggers"
              ? tx(steerRight ? "descriptionTriggersRight" : "descriptionTriggers")
              : tx(steerRight ? "descriptionCustomRight" : "descriptionCustom")
      }
      rows={[layout, pedalRow]}
    >
      <div className="mb-1 flex flex-col gap-1 border-b border-lc-line pb-2">
        {(["throttle", "brake"] as const).map((pedal) => {
          const listening = capturing?.kind === "pedal" && capturing.pedal === pedal;
          const sourceText = pedalChipLabel(sources[pedal]);
          return (
            <React.Fragment key={pedal}>
              <SettingRow
                label={PAD_PEDAL_LABELS[pedal]}
                hint={listening ? pedalCaptureText : movedText(pedal)}
                hintLive="polite"
                className={listening ? LISTENING_ROW : undefined}
              >
                <Button
                  size="sm"
                  variant={listening ? "primary" : "secondary"}
                  className={listening ? `min-w-28 ${LISTENING}` : "min-w-28"}
                  aria-label={
                    listening
                      ? tx("pressForPedal", { pedal: PAD_PEDAL_LABELS[pedal] })
                      : tx("pedalAria", { pedal: PAD_PEDAL_LABELS[pedal], source: sourceText })
                  }
                  onClick={() => capture(listening ? null : { kind: "pedal", pedal })}
                >
                  {listening ? tx("moveOrPress") : sourceText}
                </Button>
              </SettingRow>
              {anyDirectionRow(pedal)}
            </React.Fragment>
          );
        })}
        <SettingRow
          label={tx("clutch")}
          hint={clutchListening ? pedalCaptureText : movedText("clutch") ?? (sources.clutch ? tx("clutchHintSet") : tx("clutchHintUnset"))}
          hintLive="polite"
          className={clutchListening ? LISTENING_ROW : undefined}
        >
          <Button
            size="sm"
            variant={clutchListening ? "primary" : "secondary"}
            className={clutchListening ? `min-w-28 ${LISTENING}` : "min-w-28"}
            aria-label={
              capturing?.kind === "pedal" && capturing.pedal === "clutch"
                ? tx("pressForClutch")
                : sources.clutch
                  ? tx("clutchAria", { source: pedalChipLabel(sources.clutch) })
                  : tx("clutchUnsetAria")
            }
            onClick={() => capture(capturing?.kind === "pedal" && capturing.pedal === "clutch" ? null : { kind: "pedal", pedal: "clutch" })}
          >
            {capturing?.kind === "pedal" && capturing.pedal === "clutch"
              ? tx("moveOrPress")
              : pedalChipLabel(sources.clutch)}
          </Button>
          {sources.clutch && !(capturing?.kind === "pedal" && capturing.pedal === "clutch") ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => update((s) => ({ ...s, padTuning: { ...s.padTuning, pedalSources: { ...s.padTuning.pedalSources, clutch: null } } }))}
            >
              {tx("remove")}
            </Button>
          ) : null}
        </SettingRow>
        {anyDirectionRow("clutch")}
      </div>
      <div className={BUTTON_GRID}>{(essentials ? PAD_ACTIONS.filter((a) => ESSENTIAL_BUTTONS.has(a.id)) : PAD_ACTIONS).map(actionRow)}</div>
      {essentials ? (
        <Disclosure moreLabel={tx("showAll")} lessLabel={tx("showFewer")}>
          <div className={BUTTON_GRID}>{PAD_ACTIONS.filter((a) => !ESSENTIAL_BUTTONS.has(a.id)).map(actionRow)}</div>
        </Disclosure>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        {capturing?.kind === "action" && refused !== null && refusedPedal ? (
          <StatusPill tone="live">
            {tx(pedalSet === "triggers" ? (steerRight ? "refusedTriggersLeft" : "refusedTriggers") : "refused", { button: name(refused), pedal: refusedPedal })}
          </StatusPill>
        ) : capturing?.kind === "action" && gearRefused !== null ? (
          <StatusPill tone="live">{tx("gearForNeutral", { button: name(gearRefused) })}</StatusPill>
        ) : capturing?.kind === "action" ? (
          <StatusPill tone="live">{tx("capturing", { seconds: CAPTURE_TIMEOUT_S })}</StatusPill>
        ) : (
          // The same line idle, so listening changes its words and not the card's height
          <StatusPill>{tx("hint")}</StatusPill>
        )}
        {essentials ? null : (
          <Button size="sm" variant="ghost" onClick={() => setMapOpen((v) => !v)} aria-expanded={showMap}>
            {showMap ? tx("hideMap") : tx("buttonMap")}
          </Button>
        )}
      </div>
      {showMap ? map : null}
    </SettingsCard>
  );
}

/** Dead zones, curves and trigger rumble, with the live stick and trigger curves beside them (advanced) */
export function ControllerFineTuningCard() {
  const { settings, v4Physics, vehicleModel, brakeSetup } = useSettingsEnv();
  const tx = useTranslations("setup.fineTuning");
  const t = settings.padTuning;
  // The brake as the game reads it: on V4 the car's own curve with its setup as it is now (or one asked for by the address)
  const carBrake = useMemo(
    () => (v4Physics ? v4BrakeTrial(window.location.search).curve(vehicleModel, brakeSetup) : null),
    [v4Physics, vehicleModel, brakeSetup]
  );
  return (
    <SettingsCard title={tx("title")} rows={[...controllerFineTuning, triggerRumble, triggerSlip, gamepadEvents]}>
      <div className="grid gap-3 pt-2 sm:grid-cols-2">
        <StickCurve deadzone={t.deadzone} outerDeadzone={t.outerDeadzone} linearity={t.linearity} axis={padSteerAxis(t.steerStick)} />
        <PedalCurveBars tuning={t} throttle={(x) => Math.pow(x, t.throttleGamma)} brake={(x) => padBrakePedal(x, t, carBrake)} />
      </div>
    </SettingsCard>
  );
}

/** Looking around from the cockpit with the right stick, when no pedal is on it */
export function FreeLookCard() {
  const tx = useTranslations("setup.freeLook");
  return <SettingsCard title={tx("title")} rows={freeLookRows} />;
}

/** Settings > Controls > Controller */
export function ControllerSetup() {
  return (
    <>
      <SteeringFeelCard first />
      <VibrationKindsCard />
      <InputCheckCard />
      <DualSenseCard />
      <GyroSteeringCard />
      <PhoneTiltCard />
      <ControllerButtonsCard />
      <FreeLookCard />
      <ControllerFineTuningCard />
    </>
  );
}

/** The controller step of first-run setup: the pad itself first, then its feel; the fine tuning waits in Settings */
export const ControllerStep: React.FC = () => {
  const pads = useGamepads();
  return (
    <div className="flex flex-col gap-3.5">
      <ControllerButtonsCard first essentials />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-start gap-3.5">
        <SteeringFeelCard />
        {pads.some((p) => p.mapping === "standard") ? <InputCheckCard /> : null}
      </div>
      <DualSenseCard />
      {pads.some((p) => isGyroPadId(p.id)) ? <GyroSteeringCard /> : null}
      <PhoneTiltCard />
    </div>
  );
};
