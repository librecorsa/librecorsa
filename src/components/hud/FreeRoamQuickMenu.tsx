"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { useInputMode } from "@/components/menu/input-mode";
import { Icon } from "@/components/ui/icons/Icon";
import { KeyCap, PadGlyph, type PadButtonName } from "@/components/ui/prompts";
import { carById, carClassesInUse, carsByYear, type CarId } from "@/lib/cars/car-registry";
import { uiViewportWidth } from "@/lib/display/ui-frame";
import { keyLabel, MFD_DIAL_KEYS, type KeyAction, type KeyBindings } from "@/lib/input/bindings";
import { quickMenuButton } from "@/lib/quick-menu/pad";
import type { QuickMenuKey } from "@/lib/quick-menu/pad";
import {
  focusedEntry,
  markUnder,
  quickMenuEntries,
  quickMenuPick,
  quickMenuStart,
  quickMenuStep,
  sprintOfMark,
  type QuickMenuContext,
  type QuickMenuEffect,
  type QuickMenuEntry,
  type QuickMenuResult,
} from "@/lib/quick-menu/model";
import { quickMenu } from "@/lib/quick-menu/store";
import { CAMERA_MODES } from "@/lib/render/camera-modes";
import { DEFAULT_FREE_ROAM_DAMAGE, freeRoamDamage, saveFreeRoamDamage, subscribeFreeRoamDamage } from "@/lib/settings/free-roam-damage";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { saveTrafficLevel, subscribeTrafficLevel, trafficLevel } from "@/lib/settings/traffic-level";
import { useUnits } from "@/lib/settings/ui-prefs";
import { useUiZoom } from "@/lib/ui-zoom";
import { DAMAGE_LEVEL_LABELS } from "@/lib/sim/car-damage";
import { TIME_OF_DAY_LABELS, WEATHER_LABELS, type SessionConditions } from "@/lib/sim/weather";
import { activeStreetEvents } from "@/lib/street-events/data";
import { streetHud } from "@/lib/street-events/live";
import { watchStreetMap } from "@/lib/street-map";
import { streetMarkers, type StreetMarker } from "@/lib/street-markers";
import { activeStreets } from "@/lib/streets";
import { DEFAULT_TRAFFIC_LEVEL } from "@/lib/traffic/level";
import type { CameraMode } from "@/types/f1";
import { QuickMenuMap } from "./QuickMenuMap";
import { wayText } from "./StreetEventsHud";

export interface FreeRoamQuickMenuProps {
  /** The HUD is up: not paused, in a replay, under the layout editor */
  live: boolean;
  /** The HUD's scale */
  scale: number;
  phone: boolean;
  settings: PlayerSettings;
  onChangeSettings: (update: (prev: PlayerSettings) => PlayerSettings) => void;
  cameraMode: CameraMode;
  onSelectCamera?: (mode: CameraMode) => void;
  carId: CarId;
  /** Absent where the car is not the player's to change */
  onChangeCar?: (car: CarId) => void;
  /** Absent where the weather is not the player's to change */
  conditions?: { conditions: SessionConditions; onChangeConditions: (next: SessionConditions) => void };
  /** A guest in a private room: the traffic is the host's */
  guest: boolean;
  onSkipTrack?: () => void;
  /** The Settings screen, and back to the drive when it closes */
  onOpenSettings?: () => void;
}

/**
 * Free roam's quick menu: what a driver changes on the way, over the picture at its side, worked with the pad alone while
 * the car is driven on (lib/quick-menu: the buttons, what is in it and what each press does).
 */
export const FreeRoamQuickMenu: React.FC<FreeRoamQuickMenuProps> = (props) => {
  useEffect(() => quickMenu.host(), []);
  const open = useSyncExternalStore(quickMenu.subscribe, quickMenu.isOpen, () => false);
  const { live } = props;
  useEffect(() => {
    if (!live) quickMenu.close();
  }, [live, open]);
  return open && live ? <Panel {...props} /> : null;
};

/** A time or weather change is applied this long after the last press: each one restarts the sky (ms) */
const CONDITIONS_APPLY_MS = 600;
/** Keys that drive: while the menu is up they keep driving */
const DRIVING_KEYS: readonly KeyAction[] = ["throttle", "brake", "steerLeft", "steerRight", "throttleHalf", "brakeHalf", "handbrake", "burnout", "clutch", "shiftUp", "shiftDown", "boostHold"];
const DIAL_KEY: Record<(typeof MFD_DIAL_KEYS)[number], QuickMenuKey> = { mfdUp: "up", mfdDown: "down", mfdPrev: "left", mfdNext: "right" };

/** The menu's key for a keyboard press, null for one it leaves to the drive */
function menuKey(code: string, keys: KeyBindings, onMap: boolean): QuickMenuKey | null {
  if (code === "Escape") return "back";
  if (keys.quickMenu.includes(code)) return "toggle";
  if (DRIVING_KEYS.some((action) => keys[action].includes(code))) return null;
  const dial = MFD_DIAL_KEYS.find((action) => keys[action].includes(code));
  if (dial) return DIAL_KEY[dial];
  const arrow = ({ ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" } as const)[code as "ArrowUp"];
  if (arrow) return arrow;
  if (code === "Enter" || code === "NumpadEnter" || keys.mfdPage.includes(code)) return "confirm";
  if (code === "Backspace") return "back";
  if (onMap && (code === "Equal" || code === "NumpadAdd")) return "zoomIn";
  if (onMap && (code === "Minus" || code === "NumpadSubtract")) return "zoomOut";
  return null;
}

/** The sprint under way, and the nearest start from where the car is (to 10 m, so the list renders when it moves on) */
function useSprints(): QuickMenuContext["sprint"] & { at: React.RefObject<{ x: number; z: number } | null>; marks: readonly StreetMarker[] } {
  const running = useSyncExternalStore(streetHud.subscribe, () => streetHud.getState().sprint?.sprint.name ?? null, () => null);
  const at = useRef<{ x: number; z: number } | null>(null);
  const [nearest, setNearest] = useState<QuickMenuContext["sprint"]["nearest"]>(null);
  const [marks, setMarks] = useState(streetMarkers);
  useEffect(
    () =>
      watchStreetMap((f) => {
        at.current = { x: f.x, z: f.z };
        setMarks(streetMarkers());
        let best: QuickMenuContext["sprint"]["nearest"] = null;
        for (const s of activeStreetEvents()?.sprints ?? []) {
          const distanceM = Math.round(Math.hypot(s.start.x - f.x, s.start.z - f.z) / 10) * 10;
          if (!best || distanceM < best.distanceM) best = { id: s.id, name: s.name, distanceM };
        }
        setNearest((was) => (was?.id === best?.id && was?.distanceM === best?.distanceM ? was : best));
      }),
    [],
  );
  return { running, nearest, at, marks };
}

/** The side of the picture the panel takes: the one the layout's small map is not on (the reading side's start with none) */
function menuSide(): "left" | "right" {
  const map = document.querySelector("[data-street-map]")?.getBoundingClientRect();
  if (map && map.width > 0) return map.x + map.width / 2 < window.innerWidth / 2 ? "right" : "left";
  return document.documentElement.dir === "rtl" ? "right" : "left";
}

/** The HUD's layouts step down on a window under 1600 x 900 (to 0.8 at 1280 x 720), and so does the menu; a phone's
 *  rows stay as large as a finger needs */
function windowFit(uiZoom: number, phone: boolean): number {
  return phone ? 1 : Math.max(0.8, Math.min(1, uiViewportWidth() / uiZoom / 1600, window.innerHeight / uiZoom / 900));
}

const Panel: React.FC<FreeRoamQuickMenuProps> = (props) => {
  const tx = useTranslations("hud.quickMenu");
  const traffic = useTranslations("hud.pauseMenu.quick.traffic");
  const damage = useTranslations("hud.pauseMenu.quick.damage");
  const actions = useTranslations("hud.pauseMenu.actions");
  const unit = useUnits().speed;
  const { mode, family } = useInputMode();
  // Found once, as the menu opens: it never changes sides while it is up
  const [side] = useState(menuSide);
  const uiZoom = useUiZoom();
  const fit = windowFit(uiZoom, props.phone);
  const [state, setState] = useState(quickMenuStart);
  const stateRef = useRef(state);
  const sprints = useSprints();
  const level = useSyncExternalStore(subscribeTrafficLevel, trafficLevel, () => DEFAULT_TRAFFIC_LEVEL);
  const damageLevel = useSyncExternalStore(subscribeFreeRoamDamage, freeRoamDamage, () => DEFAULT_FREE_ROAM_DAMAGE);
  const net = activeStreets();
  const { audio } = props.settings;

  // Time and weather wait for the presses to stop: the list shows the pick meanwhile
  const [picked, setPicked] = useState<Partial<SessionConditions> | null>(null);
  const pickedRef = useRef(picked);
  const conditionsRef = useRef(props.conditions);
  conditionsRef.current = props.conditions;
  const applyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyConditions = () => {
    if (applyRef.current !== null) clearTimeout(applyRef.current);
    applyRef.current = null;
    const patch = pickedRef.current;
    const held = conditionsRef.current;
    if (!patch || !held) return;
    pickedRef.current = null;
    setPicked(null);
    held.onChangeConditions({ ...held.conditions, ...patch });
  };
  const queueConditions = (patch: Partial<SessionConditions>) => {
    pickedRef.current = { ...pickedRef.current, ...patch };
    setPicked(pickedRef.current);
    if (applyRef.current !== null) clearTimeout(applyRef.current);
    applyRef.current = setTimeout(applyConditions, CONDITIONS_APPLY_MS);
  };
  // Closed before the pause was over: the pick still counts
  const applyOnClose = useRef(applyConditions);
  applyOnClose.current = applyConditions;
  useEffect(() => () => applyOnClose.current(), []);

  const conditions = props.conditions ? { ...props.conditions.conditions, ...picked } : null;
  const classes = carClassesInUse();
  const ctx: QuickMenuContext = {
    sprint: { running: sprints.running, nearest: sprints.nearest },
    traffic: props.guest ? null : level,
    damage: damageLevel,
    camera: props.onSelectCamera ? props.cameraMode : null,
    conditions,
    music: { on: !audio.musicMuted && audio.raceMusicOn && audio.raceMusic > 0, volume: audio.raceMusic },
    car: props.onChangeCar
      ? { current: props.carId, classes: classes.map((k) => ({ id: k.id, cars: carsByYear(k.id).flatMap((y) => y.cars.map((c) => c.id)) })) }
      : null,
    settings: Boolean(props.onOpenSettings),
    map: net ? { bounds: net.bounds, marks: sprints.marks, at: sprints.at.current } : null,
  };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const run = (effect: QuickMenuEffect) => {
    switch (effect.kind) {
      case "close":
        return quickMenu.close();
      case "backOnRoad":
        return void quickMenu.drive()?.backOnRoad();
      case "sprintStart":
        return void quickMenu.drive()?.startSprint(effect.id);
      case "sprintGiveUp":
        return quickMenu.drive()?.giveUpSprint();
      case "traffic":
        return saveTrafficLevel(effect.level);
      case "damage":
        return saveFreeRoamDamage(effect.level);
      case "camera":
        return props.onSelectCamera?.(effect.mode);
      case "timeOfDay":
        return queueConditions({ timeOfDay: effect.timeOfDay });
      case "weather":
        // A preset replaces a custom forecast; the changeable one is rolled anew (as ConditionsPanel does)
        return queueConditions({
          weather: effect.weather,
          weatherNodes: undefined,
          ...(effect.weather === "dynamic" ? { seed: 1 + Math.floor(Math.random() * 9999) } : {}),
        });
      case "musicNext":
        return props.onSkipTrack?.();
      case "music":
        return props.onChangeSettings((prev) => ({
          ...prev,
          audio: { ...prev.audio, raceMusicOn: effect.on, raceMusic: effect.volume, musicMuted: effect.on ? false : prev.audio.musicMuted },
        }));
      case "car":
        return props.onChangeCar?.(effect.id);
      case "settings":
        return props.onOpenSettings?.();
    }
  };
  const apply = (result: QuickMenuResult) => {
    stateRef.current = result.state;
    setState(result.state);
    for (const effect of result.effects) run(effect);
  };
  const press = (key: QuickMenuKey) => {
    // Right to left, the next value lies to the left (the map keeps its compass)
    const mirrored = document.documentElement.dir === "rtl" && stateRef.current.view !== "map";
    const read: QuickMenuKey = mirrored && key === "left" ? "right" : mirrored && key === "right" ? "left" : key;
    apply(quickMenuStep(stateRef.current, read, ctxRef.current));
  };
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => quickMenu.listen((key) => pressRef.current(key)), []);
  useEffect(() => quickMenu.setZooming(state.view === "map"), [state.view]);

  const keysRef = useRef(props.settings.keys);
  keysRef.current = props.settings.keys;
  useEffect(() => {
    // Ahead of the drive's own key handler, for the keys the menu takes
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = menuKey(e.code, keysRef.current, stateRef.current.view === "map");
      if (!key) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (key === "toggle") {
        if (!e.repeat) quickMenu.close();
      } else if (!e.repeat || (key !== "confirm" && key !== "back")) pressRef.current(key);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const focused = focusedEntry(state, ctx);
  const pick = (entry: QuickMenuEntry, by: -1 | 0 | 1 = 0) => apply(quickMenuPick(stateRef.current, entry, ctxRef.current, by));

  const onOff = (on: boolean) => (on ? tx("on") : tx("off"));
  const percent = `${Math.round(ctx.music.volume * 100)}%`;
  /** Each entry's name, its value, and what a press does: open a list, step the value, or just act */
  const row = (entry: QuickMenuEntry): { label: string; value?: string; kind: "open" | "step" | "act"; off?: boolean } => {
    switch (entry) {
      case "map":
        return { label: tx("map"), kind: "open" };
      case "sprint":
        return ctx.sprint.running !== null
          ? { label: tx("sprintGiveUp"), value: ctx.sprint.running, kind: "act" }
          : { label: tx("sprintStart"), value: tx("sprintAway", { name: ctx.sprint.nearest!.name, distance: wayText(ctx.sprint.nearest!.distanceM, unit) }), kind: "act" };
      case "road":
        return { label: actions("backOnRoad"), kind: "act" };
      case "traffic":
        return { label: traffic("label"), value: traffic(ctx.traffic!), kind: "step" };
      case "damage":
        return { label: damage("label"), value: DAMAGE_LEVEL_LABELS[ctx.damage], kind: "step" };
      case "camera":
        return { label: tx("camera"), value: CAMERA_MODES[ctx.camera!].label, kind: "step" };
      case "conditions":
        return { label: tx("conditions"), value: TIME_OF_DAY_LABELS[ctx.conditions!.timeOfDay], kind: "open" };
      case "music":
        return { label: tx("music"), value: ctx.music.on ? percent : tx("off"), kind: "open" };
      case "car":
        return { label: tx("car"), value: carById(props.carId).title, kind: "open" };
      case "settings":
        return { label: tx("settings"), kind: "open" };
      case "timeOfDay":
        return { label: tx("timeOfDay"), value: TIME_OF_DAY_LABELS[ctx.conditions!.timeOfDay], kind: "step" };
      case "weather":
        return { label: tx("weather"), value: WEATHER_LABELS[ctx.conditions!.weather].label, kind: "step" };
      case "musicNext":
        return { label: tx("musicNext"), kind: "act", off: !ctx.music.on };
      case "musicOn":
        return { label: tx("musicOn"), value: onOff(ctx.music.on), kind: "step" };
      case "musicVolume":
        return { label: tx("musicVolume"), value: percent, kind: "step" };
      case "carClass":
        return { label: tx("carClass"), value: classes.find((k) => k.id === state.car?.classId)?.title ?? "", kind: "step" };
      case "carModel":
        return { label: tx("carModel"), value: state.car ? carById(state.car.carId).title : "", kind: "step" };
      case "carDrive":
        return { label: tx("carDrive"), kind: "act" };
    }
  };

  const title = state.view === "root" ? tx("title") : state.view === "map" ? tx("map") : state.view === "car" ? tx("car") : state.view === "music" ? tx("music") : tx("conditions");
  const markPicked = state.view === "map" ? markUnder(state, ctx) : null;
  const markSprint = sprintOfMark(markPicked);
  const events = activeStreetEvents();
  const markName = markPicked
    ? (markSprint !== null
        ? events?.sprints.find((s) => s.id === markSprint)?.name
        : events?.traps.find((t) => `trap:${t.id}` === markPicked.id)?.name ?? events?.sprints.find((s) => `finish:${s.id}` === markPicked.id)?.name) ?? ""
    : "";
  const car = sprints.at.current;
  const markAway = markPicked && car ? wayText(Math.hypot(markPicked.x - car.x, markPicked.z - car.z), unit) : "";

  const opener = quickMenuButton(props.settings.padButtons, props.settings.padTuning.pedalSources);
  const openerName: PadButtonName | null = opener === null ? null : (PAD_NAMES[opener] ?? null);
  const toggleKey = props.settings.keys.quickMenu[0];
  const stepping = focused !== null && row(focused).kind === "step";

  /** One line of the footer: the control on the device in hand, and what it does */
  const hint = (pad: PadButtonName | null, key: string | null, text: string) => {
    const sign = mode === "pad" ? (pad ? <PadGlyph button={pad} family={family} /> : null) : key ? <KeyCap>{key}</KeyCap> : null;
    return sign ? (
      <li className="flex items-center gap-1.5">
        {sign}
        {text}
      </li>
    ) : null;
  };

  return (
    // High at the side: the layouts that put a gauge at the side put it low. (Left to right here so that "left" and
    // "right" mean the picture's; the panel reads in the interface's direction)
    <div dir="ltr" className={`lc-safe-frame pointer-events-none fixed z-(--z-lc-overlay) flex items-start p-4 pt-[12vh] short:p-1.5 ${side === "left" ? "justify-start" : "justify-end"}`}>
      <div
        data-quick-menu=""
        dir={document.documentElement.dir || "ltr"}
        role="menu"
        aria-label={title}
        // (the mouse never takes the focus: the driving keys must not work a button)
        onMouseDown={(e) => e.preventDefault()}
        style={{ zoom: props.scale * fit }}
        // (a phone draws the glass without its blur, and its own HUD lies under the panel: solid there)
        className={`lc-glass lc-pop-in ${props.phone ? "bg-lc-void" : ""} pointer-events-auto flex max-h-full flex-col gap-1 overflow-y-auto rounded-lc-tile p-2 short:gap-0.5 short:p-1.5 ${
          state.view === "map" ? "w-[min(26rem,40dvh)] min-w-72" : props.phone ? "w-72" : "w-84"
        }`}
      >
        <div className="flex min-h-8 items-center gap-2 px-2 compact:min-h-7 short:min-h-6">
          {state.view !== "root" ? (
            <button type="button" tabIndex={-1} aria-label={tx("back")} onClick={() => press("back")} className="-ms-1 flex size-7 items-center justify-center rounded-lc-row text-lc-slate hover:text-lc-chalk short:size-6">
              <Icon name="back" size="sm" />
            </button>
          ) : null}
          <h2 className="m-0 min-w-0 flex-1 truncate text-lc-ui font-semibold text-lc-chalk">{title}</h2>
          <button type="button" tabIndex={-1} aria-label={tx("close")} onClick={() => quickMenu.close()} className="-me-1 flex size-7 items-center justify-center rounded-lc-row text-lc-slate hover:text-lc-chalk short:size-6">
            <Icon name="close" size="sm" />
          </button>
        </div>

        {state.view === "map" && net ? (
          <>
            <QuickMenuMap
              net={net}
              map={state.map}
              marks={sprints.marks}
              picked={markPicked}
              onPoint={(x, z) => apply({ state: { ...stateRef.current, map: { ...stateRef.current.map, x, z } }, effects: [] })}
            />
            <div className="flex min-h-11 items-center gap-2 px-2 compact:min-h-8">
              <p className="m-0 min-w-0 flex-1 text-lc-ui-sm text-lc-fog" aria-live="polite">
                {markPicked ? tx("sprintAway", { name: markName, distance: markAway }) : tx("mapMove")}
              </p>
              {markSprint !== null && ctx.sprint.running === null ? (
                <button type="button" tabIndex={-1} onClick={() => press("confirm")} className="shrink-0 rounded-lc-row bg-lc-line px-3 py-1.5 text-lc-ui-sm font-semibold text-lc-chalk">
                  {tx("sprintStart")}
                </button>
              ) : null}
              <span className="flex shrink-0 gap-1">
                {(["zoomOut", "zoomIn"] as const).map((key) => (
                  <button key={key} type="button" tabIndex={-1} aria-label={tx(key)} onClick={() => press(key)} className="flex size-8 items-center justify-center rounded-lc-row bg-lc-line text-lc-ui font-semibold text-lc-chalk short:size-7">
                    {key === "zoomIn" ? "+" : "−"}
                  </button>
                ))}
              </span>
            </div>
          </>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {quickMenuEntries(state.view, ctx).map((entry) => {
              const { label, value, kind, off } = row(entry);
              const on = entry === focused;
              return (
                <li
                  key={entry}
                  role="menuitem"
                  aria-current={on || undefined}
                  aria-disabled={off || undefined}
                  ref={on ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                  // (a move, not an enter: a mouse left lying where the menu opens must not take the pad's place)
                  onPointerMove={() => on || apply({ state: { ...stateRef.current, cursor: { ...stateRef.current.cursor, [stateRef.current.view]: entry } }, effects: [] })}
                  onClick={() => pick(entry)}
                  className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lc-row px-2 ring-inset compact:min-h-8.5 short:min-h-7.5 ${on ? "bg-lc-line ring-2 ring-lc-volt" : ""} ${off ? "opacity-45" : ""}`}
                >
                  <span className="shrink-0 text-lc-ui-sm font-medium text-lc-chalk">{label}</span>
                  <span className="flex min-w-0 flex-1 items-center justify-end gap-1">
                    {kind === "step" ? <Arrow name="previous" onPress={() => pick(entry, -1)} /> : null}
                    {/* (the car being picked is read whole, on two lines if need be; a preview may be cut short) */}
                    {value !== undefined ? <span className={`${entry === "carModel" ? "line-clamp-2" : "truncate"} text-lc-ui-sm tabular-nums text-lc-fog ${kind === "step" ? "min-w-16 text-center" : ""}`}>{value}</span> : null}
                    {kind === "step" ? <Arrow name="next" onPress={() => pick(entry, 1)} /> : null}
                    {kind === "open" ? <Icon name="next" size="sm" className="shrink-0 text-lc-slate" /> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {state.view === "car" && state.car && state.car.carId !== props.carId ? <p className="m-0 px-2 pt-0.5 text-lc-caption text-lc-slate">{tx("carFromStart")}</p> : null}

        {mode === "pointer" ? null : (
          <ul className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/10 px-2 pt-1.5 text-lc-caption text-lc-slate short:pt-1">
            {state.view === "map" ? (
              <>
                {hint("dpad", null, tx("move"))}
                {mode === "pad" ? (
                  <li className="flex items-center gap-1.5">
                    <PadGlyph button="lb" family={family} />
                    <PadGlyph button="rb" family={family} />
                    {tx("zoom")}
                  </li>
                ) : (
                  hint(null, "+ −", tx("zoom"))
                )}
                {hint("a", keyLabel("Enter"), markSprint !== null && ctx.sprint.running === null ? tx("sprintStart") : tx("zoomIn"))}
              </>
            ) : stepping ? (
              hint("dpad-horizontal", "← →", tx("change"))
            ) : (
              hint("a", keyLabel("Enter"), tx("select"))
            )}
            {state.view === "root" ? null : hint("b", "Esc", tx("back"))}
            {hint(openerName, toggleKey ? keyLabel(toggleKey) : null, tx("close"))}
          </ul>
        )}
      </div>
    </div>
  );
};

/** The standard layout's buttons as the prompts name them */
const PAD_NAMES: Record<number, PadButtonName> = { 0: "a", 1: "b", 2: "x", 3: "y", 4: "lb", 5: "rb", 6: "lt", 7: "rt", 8: "view", 9: "menu", 10: "l3", 11: "r3", 12: "dpad-up", 13: "dpad-down", 14: "dpad-left", 15: "dpad-right" };

/** An arrow beside a value, for a mouse or a finger (the D-pad steps it without them) */
const Arrow: React.FC<{ name: "previous" | "next"; onPress: () => void }> = ({ name, onPress }) => (
  <button
    type="button"
    tabIndex={-1}
    aria-hidden
    onClick={(e) => {
      e.stopPropagation();
      onPress();
    }}
    className="flex size-7 shrink-0 items-center justify-center rounded-lc-row text-lc-slate hover:text-lc-chalk short:size-6"
  >
    <Icon name={name} size="sm" />
  </button>
);
