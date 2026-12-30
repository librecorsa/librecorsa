"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CameraMode } from "@/types/f1";
import type { ReplayCarOption } from "@/lib/drive-session";
import type { ReplayLapMarker } from "@/lib/sim/replay-buffer";
import type { ReplayHighlight, ReplayHighlightKind } from "@/lib/sim/replay-highlights";
import { BROADCAST_CHOICES, type BroadcastChoice } from "@/lib/broadcast/programme";
import { ALL_CAMERA_MODES, CAMERA_MODES } from "@/lib/render/camera-modes";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useEdgeFade } from "@/components/ui/edge-fade";
import { Icon } from "@/components/ui/icons/Icon";
import { ArrowKeys, KeyCap } from "@/components/ui/prompts";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { ClipExportButton, type ClipExportProps } from "./ClipExport";
import { HUD_BEST, HUD_CAUTION, HUD_CYAN, HUD_GAIN, HUD_GLASS, HUD_LBL, HUD_LOSS, HUD_WHITE } from "./hud-format";
import { HUD_CHOSEN, HUD_CONTROL, HUD_IDLE } from "./styles/hud-style-parts";
import { usePhoneLayout } from "./styles/PhoneHud";

const SPEEDS = [-4, -2, -1, -0.5, -0.25, 0.25, 0.5, 1, 2, 4] as const;
const PHONE_SPEEDS = [-1, 0.5, 1, 2] as const;
/** With the television graphics up the controls leave the picture after this long untouched (ms) */
const IDLE_MS = 3500;
/** Arrow-key seek step (s) */
const SEEK_STEP_S = 5;
/**
 * Each kind of highlight's mark on the timeline, six apart in either palette (the colour-blind one moves the semantic
 * colours: chalk and cyan stay put)
 */
const HIGHLIGHT_COLOR: Record<ReplayHighlightKind, string> = {
  contact: HUD_LOSS,
  wall: HUD_CAUTION,
  overtake: HUD_GAIN,
  offTrack: HUD_WHITE,
  slide: HUD_CYAN,
  fastestLap: HUD_BEST,
};
/** The controls' way out of the picture and back while the television graphics are up */
const FADES = "transition-[opacity,translate] duration-300 ease-out motion-reduce:transition-none";
const FADED = "pointer-events-none translate-y-3 opacity-0";
/** A small tag beside the replay clock (the kept race, the window's last minutes) */
const REPLAY_TAG = "lc-mono shrink-0 rounded-lc-nub border border-white/10 bg-lc-void/70 px-1.5 py-px text-[10px] font-semibold whitespace-nowrap text-lc-fog";

function formatReplayClock(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return mins > 0
    ? `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`
    : `${rem.toFixed(1)} s`;
}

export interface ReplayBarProps {
  timeS: number;
  startS: number;
  endS: number;
  playing: boolean;
  speed: number;
  cameraMode: CameraMode;
  cameraLabel: string;
  focusedCarId: string;
  cars: readonly ReplayCarOption[];
  lapMarkers?: readonly ReplayLapMarker[];
  onTogglePlay: () => void;
  onSeek: (tS: number) => void;
  onSpeed: (speed: number) => void;
  onStepFrame?: (dir: 1 | -1) => void;
  onSelectCamera?: (mode: CameraMode) => void;
  /** The television director picks the car and the camera; with `onDirect`, it heads the camera list */
  directing?: boolean;
  onDirect?: (on: boolean) => void;
  onCycleCamera: () => void;
  onCycleCar?: (dir: 1 | -1) => void;
  onExit: () => void;
  /** Resumes live driving from the scrubbed replay timestamp (Practice & AI races only; invalidates current lap) */
  onFlashback?: () => void;
  /** Label of the key that leaves the replay */
  exitKeyLabel?: string;
  /** Label of the key that toggles Free camera (e.g. "F7") */
  freeCameraKeyLabel?: string;
  /** Exporting a clip of the replay (ClipExport.tsx); the button shows only where the browser encodes video */
  clip?: Pick<ClipExportProps, "record" | "drawHeight" | "soundRate" | "trackId" | "overlay">;
  /** Watching the kept replay of the last online race */
  kept?: boolean;
  /** Keeps this replay on the device (the title menu's Replays); absent where there's nothing new to save */
  onSave?: () => void;
  /** "failed": the device wouldn't keep it, and `onSave` downloads it */
  saveState?: "idle" | "saving" | "saved" | "failed";
  /** The run outlasted the replay's window: it holds the last this many minutes */
  windowMinutes?: number;
  /** A flashback reaches back less than the replay does: this many minutes (absent: as far as the replay) */
  flashbackReachMinutes?: number;
  /** The replay HUD (the followed car's speed, gear, place and inputs) is shown; with `onToggleHud`, its switch shows */
  hudShown?: boolean;
  onToggleHud?: () => void;
  /** Music replay: the cameras cut in time with the replay's music; with `onToggleMusicReplay`, its switch shows */
  musicReplay?: boolean;
  onToggleMusicReplay?: () => void;
  /** The replay's music is muted or at zero: Music replay has nothing to cut to, and its tooltip says so */
  musicSilent?: boolean;
  /** The replay's highlights, marked on the timeline; with `onPlayHighlights`, the reel's button shows */
  highlights?: readonly ReplayHighlight[];
  /** The highlights reel playing: which one is on */
  reel?: { index: number; count: number } | null;
  onPlayHighlights?: () => void;
  onSkipHighlight?: () => void;
  onStopHighlights?: () => void;
  /**
   * The television graphics over the picture (ReplayLayer.tsx): their look, and whether they are up. While they are,
   * the controls fade as the replay plays untouched
   */
  graphics?: { choice: BroadcastChoice; onChoose: (choice: BroadcastChoice) => void; shown: boolean };
  /** How much of the window's bottom the controls take (px), each time it changes: what else is on screen keeps clear */
  onControls?: (px: number) => void;
  /** The camera desk (CameraDeskPanel.tsx): its button shows, but not on a phone, which has no room for it */
  desk?: { open: boolean; onToggle: () => void };
}

/**
 * True once the controls have gone untouched for a while as the replay plays: no pointer, key, wheel or focus moved.
 * Never while something opened from them is (`held`), nor with the focus of a keyboard or a pad moving through them
 */
function useIdle(enabled: boolean, held: () => boolean): boolean {
  const [idle, setIdle] = React.useState(false);
  const heldNow = useRef(held);
  heldNow.current = held;
  useEffect(() => {
    if (!enabled) return setIdle(false);
    let timer = 0;
    const wait = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (heldNow.current() ? wait() : setIdle(true)), IDLE_MS);
    };
    const wake = () => {
      setIdle(false);
      wait();
    };
    // A page that moves under a resting pointer sends moves of nothing
    const onMove = (e: PointerEvent) => {
      if (e.movementX !== 0 || e.movementY !== 0) wake();
    };
    wait();
    const events = ["pointerdown", "keydown", "wheel", "focusin"] as const;
    window.addEventListener("pointermove", onMove, { passive: true });
    for (const e of events) window.addEventListener(e, wake, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      for (const e of events) window.removeEventListener(e, wake, { capture: true });
    };
  }, [enabled]);
  return enabled && idle;
}

/**
 * Bottom-centre cinema transport bar for instant & full-race replays.
 * Supports reverse / slow-mo / fast-forward playback, frame stepping, lap markers,
 * car focus switching, and direct selection of every camera angle including Free camera.
 */
export const ReplayBar: React.FC<ReplayBarProps> = ({
  timeS,
  startS,
  endS,
  playing,
  speed,
  cameraMode,
  cameraLabel,
  focusedCarId,
  cars,
  lapMarkers = [],
  onTogglePlay,
  onSeek,
  onSpeed,
  onStepFrame,
  onSelectCamera,
  directing = false,
  onDirect,
  onCycleCamera,
  onCycleCar,
  onExit,
  onFlashback,
  exitKeyLabel = "T",
  freeCameraKeyLabel = "F7",
  clip,
  kept = false,
  onSave,
  saveState = "idle",
  windowMinutes,
  flashbackReachMinutes,
  hudShown = false,
  onToggleHud,
  musicReplay = false,
  onToggleMusicReplay,
  musicSilent = false,
  highlights = [],
  reel = null,
  onPlayHighlights,
  onSkipHighlight,
  onStopHighlights,
  graphics,
  onControls,
  desk,
}) => {
  // The clip dialog is open: the bar's keys (play, seek, step, car) stand aside, the replay waits under it
  const [clipOpen, setClipOpen] = React.useState(false);
  // Collapses the transport bar to a minimal corner pill so the track and car stay completely unobstructed (especially on phones)
  const [controlsHidden, setControlsHidden] = React.useState(false);
  const phone = usePhoneLayout();
  const shown = Math.min(endS, Math.max(startS, timeS));
  const durationS = Math.max(0, endS - startS);
  const elapsedS = Math.max(0, shown - startS);
  const inFreeCam = cameraMode === "free";
  // The bar re-renders with the replay clock: its words are resolved once per language
  const tx = useTranslations("hud.replayBar");
  const L = useMemo(
    () => ({
      region: tx("region"),
      hideControls: tx("hideControls"),
      showControls: tx("showControls"),
      transport: tx("transport"),
      previousFrame: tx("previousFrame"),
      previousFrameTitle: tx("previousFrameTitle", { key: "," }),
      pause: tx("pause"),
      play: tx("play"),
      playPauseTitle: tx("playPauseTitle"),
      playPauseTitleKey: tx("playPauseTitleKey", { key: "Space" }),
      nextFrame: tx("nextFrame"),
      nextFrameTitle: tx("nextFrameTitle", { key: "." }),
      timeline: tx("timeline"),
      playbackSpeed: tx("playbackSpeed"),
      focusedCar: tx("focusedCar"),
      previousCar: tx("previousCar"),
      previousCarTitle: tx("previousCarTitle", { key: "Shift+Tab" }),
      switchCarTitle: tx("switchCarTitle", { key: "Tab" }),
      nextCar: tx("nextCar"),
      nextCarTitle: tx("nextCarTitle", { key: "Tab" }),
      cameraAngle: tx("cameraAngle"),
      cycleCamera: tx("cycleCamera"),
      flashbackTitle: tx("flashbackTitle", { key: "F" }),
      flashback: tx("flashback"),
      exit: tx("exit"),
      hintFreeCam: tx("hints.freeCam"),
      hintPlayPause: tx("hints.playPause"),
      hintSeek: tx("hints.seek", { seconds: SEEK_STEP_S }),
      hintStep: tx("hints.step"),
      hintSwitchCar: tx("hints.switchCar"),
      hintFreeCamKey: tx("hints.freeCamKey"),
      hintFlashback: tx("hints.flashback"),
      lastRace: tx("lastRace"),
      save: tx("save"),
      saved: tx("saved"),
      saveTitle: tx("saveTitle"),
      download: tx("download"),
      showHud: tx("showHud"),
      hideHud: tx("hideHud"),
      musicReplay: tx("musicReplay"),
      musicReplayTitle: tx("musicReplayTitle"),
      musicReplaySilentTitle: tx("musicReplaySilentTitle"),
      highlights: tx("highlights"),
      skipHighlight: tx("skipHighlight"),
      skipHighlightTitle: tx("skipHighlightTitle", { key: "N" }),
      stopHighlights: tx("stopHighlights"),
      stopHighlightsTitle: tx("stopHighlightsTitle"),
    }),
    [tx]
  );
  const tg = useTranslations("hud.replayGraphics");
  const graphicsOptions = useMemo(() => BROADCAST_CHOICES.map((id) => ({ id, label: tg(`choice.${id}`), detail: tg(`detail.${id}`) })), [tg]);
  const windowText = windowMinutes !== undefined ? tx("lastMinutes", { minutes: windowMinutes }) : null;
  const reachText = flashbackReachMinutes !== undefined ? tx("flashbackReach", { minutes: flashbackReachMinutes }) : null;
  const markers = useMemo(
    () => lapMarkers.slice(0, 8).map((m) => ({ ...m, title: tx("jumpToLap", { lap: m.lap }), text: tx("lapMarker", { lap: m.lap }) })),
    [lapMarkers, tx]
  );

  const highlightsTitle = useMemo(() => tx("highlightsTitle", { count: highlights.length }), [tx, highlights.length]);
  // The highlight on in the reel, in words: who did what
  const reelCaption = useMemo(() => {
    if (!reel) return null;
    const h = highlights[reel.index];
    if (!h) return null;
    const name = (id: string | undefined) => cars.find((c) => c.id === id)?.label ?? "";
    const what = h.kind === "contact" && !h.otherId ? "contactAlone" : h.kind;
    return `${tx("highlightCount", { index: reel.index + 1, count: reel.count })} · ${tx(`highlightKind.${what}`, { car: name(h.carId), other: name(h.otherId) })}`;
  }, [reel, highlights, cars, tx]);

  const canDirect = Boolean(onDirect);
  const cameraOptions = useMemo(
    () => [
      ...(canDirect ? [{ id: "director" as const, label: tx("director"), detail: tx("directorDetail") }] : []),
      ...ALL_CAMERA_MODES.map((id) => ({ id, label: CAMERA_MODES[id].label, detail: CAMERA_MODES[id].blurb })),
    ],
    [tx, canDirect]
  );
  const chooseCamera = (id: CameraMode | "director") => {
    if (id === "director") return onDirect?.(true);
    if (directing) onDirect?.(false);
    onSelectCamera?.(id);
  };

  const focusedCar = useMemo(
    () => cars.find((c) => c.id === focusedCarId) ?? cars[0] ?? null,
    [cars, focusedCarId]
  );

  const barRef = useRef<HTMLElement>(null);
  const onAir = graphics?.shown ?? false;
  const idle = useIdle(onAir && playing && !clipOpen, () => Boolean(barRef.current?.querySelector('[aria-expanded="true"]')));
  useEffect(() => {
    if (!onControls) return;
    // The corner pill leaves the middle free, where the graphics are
    const box = controlsHidden || idle ? null : barRef.current;
    const measure = () => {
      onControls(box ? Math.max(0, window.innerHeight - box.getBoundingClientRect().top) : 0);
    };
    measure();
    if (!box) return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    window.addEventListener("resize", measure);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [onControls, controlsHidden, idle]);
  // Enable gamepad / keyboard menu navigation inside ReplayBar (keyboardBack: false keeps Esc on the shell pause handler)
  useFocusNav(barRef, { onBack: onExit, enabled: !inFreeCam && !clipOpen, keyboardBack: false });

  // The key listeners read the latest clock and callbacks from here, so they are added once
  const canCycleCar = Boolean(onCycleCar && cars.length > 1);
  const onSkip = reel ? onSkipHighlight : undefined;
  const latest = useRef({ timeS, startS, endS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, clipOpen, onSkip });
  latest.current = { timeS, startS, endS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, clipOpen, onSkip };

  useEffect(() => {
    const clamp = (t: number) => Math.min(latest.current.endS, Math.max(latest.current.startS, t));
    let spaceHandled = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || latest.current.clipOpen) return;
      const { timeS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, onSkip } = latest.current;
      const target = e.target as HTMLElement | null;
      const isRangeInput = target instanceof HTMLInputElement && target.type === "range";
      const inMenuPopup = Boolean(target?.closest('[role="listbox"], [role="menu"]'));
      if (
        inMenuPopup ||
        (target &&
          !isRangeInput &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable))
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // While flying Free camera, Space and Arrow keys move the camera instead of controlling playback
      if (!inFreeCam && (e.code === "Space" || e.key === " ")) {
        e.preventDefault();
        spaceHandled = true;
        onTogglePlay();
      } else if (!inFreeCam && e.key === "ArrowLeft") {
        e.preventDefault();
        onSeek(clamp(timeS - SEEK_STEP_S));
      } else if (!inFreeCam && e.key === "ArrowRight") {
        e.preventDefault();
        onSeek(clamp(timeS + SEEK_STEP_S));
      } else if (onStepFrame && (e.code === "Comma" || e.key === ",")) {
        e.preventDefault();
        onStepFrame(-1);
      } else if (onStepFrame && (e.code === "Period" || e.key === ".")) {
        e.preventDefault();
        onStepFrame(1);
      } else if (canCycleCar && onCycleCar && e.code === "Tab") {
        e.preventDefault();
        onCycleCar(e.shiftKey ? -1 : 1);
      } else if (onFlashback && (e.code === "KeyF" || e.key === "f" || e.key === "F")) {
        e.preventDefault();
        onFlashback();
      } else if (onSkip && !inFreeCam && e.code === "KeyN") {
        e.preventDefault();
        onSkip();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!spaceHandled || (e.code !== "Space" && e.key !== " ")) return;
      spaceHandled = false;
      e.preventDefault();
    };
    // Capture phase so replay transport shortcuts (←/→ seek) consume keys before useFocusNav's bubble listener
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  const fill = durationS > 0 ? (elapsedS / durationS) * 100 : 100;
  const speedText = (s: number) => (s < 0 ? `\u2212${Math.abs(s)}×` : `${s}×`);
  const visibleSpeeds = phone ? PHONE_SPEEDS : SPEEDS;
  const btnSize = phone ? "xs" : "sm";
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsFade = useEdgeFade(toolsRef, phone && !controlsHidden);
  const graphicsSelect = (className: string) =>
    graphics ? <Select aria-label={tg("label")} options={graphicsOptions} value={graphics.choice} onChange={graphics.onChoose} compact={phone} className={className} /> : null;
  const exitButton = (
    <Button variant="secondary" size={btnSize} prompt={<KeyCap>{exitKeyLabel}</KeyCap>} onClick={onExit} className="shrink-0">
      {L.exit}
    </Button>
  );

  return (
    <>
      {/* Cinema letterbox while the replay runs (hidden on short phone screens so the viewport stays clear). The
          television graphics have the whole picture instead, and the camera desk needs it */}
      {onAir || desk?.open ? null : (
        <>
          <div aria-hidden className="lc-ui-zoom pointer-events-none fixed inset-x-0 top-0 z-[-1] h-10 bg-black sm:h-14 short:hidden" />
          <div aria-hidden className="lc-ui-zoom pointer-events-none fixed inset-x-0 bottom-0 z-[-1] h-10 bg-black sm:h-14 short:hidden" />
        </>
      )}

      {controlsHidden ? (
        <div
          role="toolbar"
          aria-label={L.region}
          className={`lc-ui-zoom ${FADES} ${idle ? FADED : "pointer-events-auto"} fixed bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] right-[max(0.75rem,env(safe-area-inset-right))] z-(--z-lc-overlay) inline-flex items-center gap-1.5 rounded-full p-1 text-lc-chalk ${HUD_GLASS}`}
        >
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? L.pause : L.play}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-lc-volt text-lc-void shadow-lc-focus"
          >
            <Icon name={playing ? "pause" : "play"} size="sm" />
          </button>
          <button
            type="button"
            onClick={() => setControlsHidden(false)}
            aria-label={L.showControls}
            title={L.showControls}
            className={`inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL}`}
          >
            <Icon name="show" size="sm" />
          </button>
          <Button variant="secondary" size="xs" onClick={onExit}>
            {L.exit}
          </Button>
        </div>
      ) : (
      <section
        ref={barRef}
        role="toolbar"
        aria-label={L.region}
        className={`lc-ui-zoom ${FADES} ${idle ? FADED : "pointer-events-auto"} fixed left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] mx-auto z-(--z-lc-overlay) flex max-w-288 flex-col rounded-lc-tile text-lc-chalk ${HUD_GLASS} ${
          phone
            ? "bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] gap-1.5 px-2.5 py-1.5"
            : "bottom-[calc(env(safe-area-inset-bottom,0px)+3.5rem)] gap-2.5 px-3.5 py-3 sm:bottom-[calc(env(safe-area-inset-bottom,0px)+76px)] short:bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] short:gap-1.5 short:py-1.5"
        }`}
      >
        <div className={`flex items-center ${phone ? "gap-2" : "gap-2.5 sm:gap-3"}`}>
          <div role="group" aria-label={L.transport} className={`flex shrink-0 items-center ${phone ? "gap-1" : "gap-1.5"}`}>
            {onStepFrame ? (
              <button
                type="button"
                onClick={() => onStepFrame(-1)}
                aria-label={L.previousFrame}
                title={L.previousFrameTitle}
                className={`inline-flex cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
              >
                <Icon name="previous" size={phone ? "xs" : "sm"} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={playing ? L.pause : L.play}
              title={inFreeCam ? L.playPauseTitle : L.playPauseTitleKey}
              className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lc-row bg-lc-volt text-lc-void shadow-lc-focus transition-[background-color,transform,scale] duration-150 hover:bg-lc-volt-hi active:scale-[0.97] active:bg-lc-volt-dim motion-reduce:active:scale-100 ${phone ? "size-8" : "size-10 sm:size-11"}`}
            >
              <Icon name={playing ? "pause" : "play"} size={phone ? "sm" : "md"} />
            </button>
            {onStepFrame ? (
              <button
                type="button"
                onClick={() => onStepFrame(1)}
                aria-label={L.nextFrame}
                title={L.nextFrameTitle}
                className={`inline-flex cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
              >
                <Icon name="next" size={phone ? "xs" : "sm"} />
              </button>
            ) : null}
          </div>

          <div className={`flex min-w-30 flex-1 flex-col ${phone ? "gap-0.5" : "gap-1.5"}`}>
            <div className={`flex items-center justify-between gap-2 ${HUD_LBL}`}>
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span>{formatReplayClock(elapsedS)}</span>
                {kept ? <span className={REPLAY_TAG}>{L.lastRace}</span> : null}
                {windowText && !reelCaption ? <span className={REPLAY_TAG}>{windowText}</span> : null}
                {reachText && !reelCaption ? <span className={REPLAY_TAG}>{reachText}</span> : null}
                {reelCaption ? (
                  <span role="status" className={`${REPLAY_TAG} min-w-0 truncate`}>
                    {reelCaption}
                  </span>
                ) : null}
              </span>
              {!phone && !reelCaption && lapMarkers.length > 1 ? (
                <div className="hidden items-center gap-1 sm:flex">
                  {markers.map((m) => (
                    <button
                      key={`lap-${m.lap}-${m.timeS}`}
                      type="button"
                      onClick={() => onSeek(m.timeS)}
                      className="lc-mono cursor-pointer rounded-lc-nub border border-white/10 bg-lc-void/70 px-1.5 py-0.5 text-[10px] font-semibold text-lc-fog transition-colors hover:border-white/25 hover:text-lc-chalk"
                      title={m.title}
                    >
                      {m.text}
                    </button>
                  ))}
                </div>
              ) : null}
              <span>{formatReplayClock(durationS)}</span>
            </div>
            <div className="relative flex items-center">
              {durationS > 0 && highlights.length > 0 ? (
                <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
                  {highlights.map((h, i) => {
                    const at = ((h.tS - startS) / durationS) * 100;
                    if (at < 0 || at > 100) return null;
                    const on = reel !== null && reel.index === i;
                    return (
                      <span
                        key={`${h.kind}-${h.tS}`}
                        className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-lc-void/80 ${phone ? "h-3.5 w-1" : "h-4 w-1"} ${on ? "scale-y-150" : ""}`}
                        style={{ left: `${at.toFixed(2)}%`, backgroundColor: HIGHLIGHT_COLOR[h.kind] }}
                      />
                    );
                  })}
                </div>
              ) : null}
              <input
                type="range"
                aria-label={L.timeline}
                aria-valuetext={tx("timelineValue", { elapsed: formatReplayClock(elapsedS), duration: formatReplayClock(durationS) })}
                min={startS}
                max={endS}
                step={0.01}
                value={shown}
                onChange={(e) => onSeek(Number(e.target.value))}
                onPointerUp={(e) => e.currentTarget.blur()}
                className={`lc-range w-full ${phone ? "-my-1 h-5 [--lc-track:6px]" : "-my-2 h-6 [--lc-track:8px]"}`}
                style={{ "--lc-fill": `${fill.toFixed(2)}%` } as React.CSSProperties}
              />
            </div>
          </div>

          {/* A phone held sideways has room for it beside the timeline, and none to spare below */}
          {phone ? graphicsSelect("shrink-0 max-sm:hidden") : null}
          {onToggleMusicReplay ? (
            <button
              type="button"
              onClick={onToggleMusicReplay}
              aria-pressed={musicReplay}
              aria-label={L.musicReplay}
              title={musicSilent ? L.musicReplaySilentTitle : L.musicReplayTitle}
              className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void ${HUD_CONTROL} ${
                musicReplay ? HUD_CHOSEN : HUD_IDLE
              } ${phone ? "size-7" : "size-9"}`}
            >
              <Icon name="music" size={phone ? "xs" : "sm"} />
            </button>
          ) : null}
          {desk && !phone ? (
            <button
              type="button"
              onClick={desk.onToggle}
              aria-pressed={desk.open}
              aria-label={tx("cameraDesk")}
              title={tx("cameraDeskTitle")}
              className={`inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void ${HUD_CONTROL} ${desk.open ? HUD_CHOSEN : HUD_IDLE}`}
            >
              <Icon name="camera" size="sm" />
            </button>
          ) : null}
          {onToggleHud ? (
            <button
              type="button"
              onClick={onToggleHud}
              aria-pressed={hudShown}
              aria-label={hudShown ? L.hideHud : L.showHud}
              title={hudShown ? L.hideHud : L.showHud}
              className={`inline-flex shrink-0 items-center justify-center rounded-lc-row border border-lc-line bg-lc-void ${HUD_CONTROL} ${
                hudShown ? HUD_CHOSEN : HUD_IDLE
              } ${phone ? "size-7" : "size-9"}`}
            >
              <Icon name="hud" size={phone ? "xs" : "sm"} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setControlsHidden(true)}
            aria-label={L.hideControls}
            title={L.hideControls}
            className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
          >
            <Icon name="hide" size={phone ? "xs" : "sm"} />
          </button>
        </div>

        {/* On a phone what doesn't fit is swiped to, and the way out stays in sight beside it */}
        <div className={`flex items-center ${phone ? "gap-1.5" : "flex-wrap justify-between gap-2"}`}>
          <div
            ref={toolsRef}
            className={phone ? "flex min-w-0 flex-1 items-center justify-between gap-1.5 overflow-x-auto [scrollbar-width:none]" : "contents"}
            style={toolsFade}
          >
            <div
              role="group"
              aria-label={L.playbackSpeed}
              className={`flex shrink-0 rounded-lc-row border border-lc-line bg-lc-void ${phone ? "p-0.5" : "p-1"}`}
            >
              {visibleSpeeds.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSpeed(s)}
                  aria-pressed={speed === s}
                  className={`lc-data rounded-lc-nub ${HUD_CONTROL} ${
                    phone
                      ? "inline-flex h-7 min-w-8 items-center justify-center px-1.5 text-[11px]"
                      : `h-8 min-w-9.5 px-2 text-[12px] ${Math.abs(s) === 4 ? "hidden sm:inline-flex items-center justify-center" : "inline-flex items-center justify-center"}`
                  } ${speed === s ? HUD_CHOSEN : HUD_IDLE}`}
                >
                  {speedText(s)}
                </button>
              ))}
            </div>

            <div className={`flex items-center ${phone ? "shrink-0 flex-nowrap gap-1.5" : "flex-wrap gap-2"}`}>
              {cars.length > 1 && focusedCar && onCycleCar ? (
                <div
                  role="group"
                  aria-label={L.focusedCar}
                  className="inline-flex shrink-0 items-center rounded-lc-row border border-lc-line bg-lc-void p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => onCycleCar(-1)}
                    aria-label={L.previousCar}
                    title={L.previousCarTitle}
                    className={`inline-flex cursor-pointer items-center justify-center rounded-lc-nub text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-8"}`}
                  >
                    <Icon name="previous" size="xs" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onCycleCar(1)}
                    title={L.switchCarTitle}
                    className={`inline-flex cursor-pointer items-center justify-center gap-1.5 font-semibold text-lc-chalk ${phone ? "h-7 min-w-12 px-1.5 text-[11px]" : "h-8 min-w-16 px-2 text-[12px]"}`}
                  >
                    <span
                      aria-hidden
                      className="h-3 w-1 shrink-0 rounded-full"
                      style={{ backgroundColor: focusedCar.color }}
                    />
                    <span className="lc-mono tracking-[0.06em]">{focusedCar.label}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onCycleCar(1)}
                    aria-label={L.nextCar}
                    title={L.nextCarTitle}
                    className={`inline-flex cursor-pointer items-center justify-center rounded-lc-nub text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-8"}`}
                  >
                    <Icon name="next" size="xs" />
                  </button>
                </div>
              ) : null}

              {graphicsSelect(phone ? "min-w-26 shrink-0 sm:hidden" : "h-9 min-w-34 text-[12px]")}

              {onSelectCamera ? (
                <Select
                  aria-label={L.cameraAngle}
                  options={cameraOptions}
                  value={directing && !inFreeCam ? "director" : cameraMode}
                  onChange={chooseCamera}
                  compact={phone}
                  className={phone ? "min-w-26 shrink-0" : "h-9 min-w-34 text-[12px]"}
                />
              ) : (
                <Button variant="secondary" size={btnSize} icon={<Icon name="camera" />} onClick={onCycleCamera} title={L.cycleCamera} className="shrink-0">
                  {cameraLabel}
                </Button>
              )}

              {reel && onSkipHighlight ? (
                <>
                  <Button variant="primary" size={btnSize} icon={<Icon name="skip" />} prompt={phone ? undefined : <KeyCap tone="ink">N</KeyCap>} onClick={onSkipHighlight} title={L.skipHighlightTitle} className="shrink-0">
                    {L.skipHighlight}
                  </Button>
                  {onStopHighlights ? (
                    <Button variant="secondary" size={btnSize} icon={<Icon name="close" />} onClick={onStopHighlights} title={L.stopHighlightsTitle} className="shrink-0">
                      {L.stopHighlights}
                    </Button>
                  ) : null}
                </>
              ) : onPlayHighlights && highlights.length > 0 ? (
                <Button variant="secondary" size={btnSize} icon={<Icon name="flyingLap" />} onClick={onPlayHighlights} title={highlightsTitle} className="shrink-0">
                  {L.highlights}
                </Button>
              ) : null}

              {onFlashback ? (
                <Button
                  variant="primary"
                  size={btnSize}
                  icon={<Icon name="restart" />}
                  prompt={<KeyCap tone="ink">F</KeyCap>}
                  onClick={onFlashback}
                  title={L.flashbackTitle}
                  className="shrink-0"
                >
                  {L.flashback}
                </Button>
              ) : null}

              {onSave ? (
                <Button
                  variant="secondary"
                  size={btnSize}
                  icon={<Icon name={saveState === "saved" ? "check" : saveState === "failed" ? "download" : "downloaded"} />}
                  loading={saveState === "saving"}
                  disabled={saveState === "saved"}
                  onClick={onSave}
                  title={saveState === "failed" ? L.download : L.saveTitle}
                  className="shrink-0"
                >
                  {saveState === "saved" ? L.saved : saveState === "failed" ? L.download : L.save}
                </Button>
              ) : null}

              {clip ? <ClipExportButton startS={startS} timeS={shown} record={clip.record} drawHeight={clip.drawHeight} soundRate={clip.soundRate} trackId={clip.trackId} overlay={clip.overlay} cuts={musicReplay && !musicSilent && !inFreeCam} directed={directing && !inFreeCam} compact={phone} onOpenChange={setClipOpen} /> : null}

              {phone ? null : exitButton}
            </div>
          </div>
          {phone ? exitButton : null}
        </div>
      </section>
      )}

      <div
        aria-hidden
        className={`lc-ui-zoom ${FADES} ${idle ? FADED : ""} pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom,0px)+18px)] left-1/2 z-(--z-lc-overlay) hidden -translate-x-1/2 items-center gap-5 text-[13px] font-semibold whitespace-nowrap text-lc-fog sm:flex pointer-coarse:hidden short:hidden`}
      >
        {inFreeCam ? (
          <span className="lc-mono text-[12px] text-lc-fog">
            {L.hintFreeCam}
          </span>
        ) : (
          <>
            <span className="inline-flex items-center gap-2">
              <KeyCap>Space</KeyCap>
              {L.hintPlayPause}
            </span>
            <span className="inline-flex items-center gap-2">
              <ArrowKeys set="horizontal" />
              {L.hintSeek}
            </span>
            <span className="inline-flex items-center gap-2">
              <KeyCap>,</KeyCap>
              <KeyCap>.</KeyCap>
              {L.hintStep}
            </span>
            {cars.length > 1 ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>Tab</KeyCap>
                {L.hintSwitchCar}
              </span>
            ) : null}
            {freeCameraKeyLabel && freeCameraKeyLabel !== "—" ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>{freeCameraKeyLabel}</KeyCap>
                {L.hintFreeCamKey}
              </span>
            ) : null}
            {onFlashback ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>F</KeyCap>
                {L.hintFlashback}
              </span>
            ) : null}
          </>
        )}
      </div>
    </>
  );
};
