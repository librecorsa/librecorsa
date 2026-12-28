/**
 * DriveSession keyboard keydown handler, extracted so the exact handler used by DriveSession can
 * be executed directly in unit tests without constructing WebGL/audio/physics state.
 */

import { isMfdDialKey, ORIGINAL_MFD_DIALS, type KeyAction, type MfdDialKey } from "./bindings";
import { isHeldKeyAction, isTextInputTarget, type HeldKeyAction, type PhysicalKeys } from "./held-keys";
import { isSessionActionAllowed } from "./keyboard-guards";
import { nudgeStepForKey, type CameraNudge } from "../settings/camera-nudges";

/** Subset of KeyboardEvent read by the DriveSession keydown handler */
export interface SessionKeyDownEventLike {
  code: string;
  key: string;
  repeat: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

export interface SessionKeyDownDeps {
  readonly physicalKeys: PhysicalKeys;
  readonly freeCamMoveCodes: ReadonlySet<string>;
  readonly freeCamKeys: Set<string>;
  readonly cameraNudgeCodes: Set<string>;
  readonly boundAltsHeld: Set<string>;
  getSeatPanel(): boolean;
  getAppPhase(): string;
  getPaused(): boolean;
  getGpuLost(): boolean;
  getPodiumPlaying(): boolean;
  getPreRacePlaying(): boolean;
  getFreeCamInteractive(): boolean;
  getReplayActive(): boolean;
  getCoolDownActive(): boolean;
  getWatching(): boolean;
  getKeyLookup(): ReadonlyMap<string, KeyAction>;
  unlockAudio(): void;
  skipPodium(): void;
  preRaceStartNow(): void;
  preRacePress(): void;
  togglePause(): void;
  toggleFreeCamera(): void;
  resetFreeCamera(): void;
  adjustFreeCameraFov(deltaDeg: number): void;
  applyCameraNudge(step: Partial<CameraNudge> | null): void;
  adjustOnboardFov(step: -1 | 1): void;
  activateSlashBoost(): void;
  addTowKey(code: string): void;
  dispatchMfdDial(action: MfdDialKey): void;
  cycleCamera(): void;
  startCameraHold(): void;
  holdKey(action: HeldKeyAction): void;
  setGearUpHeld(): void;
  runAction(action: Exclude<KeyAction, HeldKeyAction>): void;
}

function isTargetInOverlayNav(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  if (typeof Element !== "undefined" && !(target instanceof Element)) return false;
  const closest = (target as { closest?: (selector: string) => unknown }).closest;
  if (typeof closest !== "function") return false;
  return closest.call(target, '[role="dialog"], [role="listbox"], [role="menu"]') !== null;
}

export function createSessionKeyDownHandler(deps: SessionKeyDownDeps): (e: SessionKeyDownEventLike) => void {
  /** Typed "/boost" so far */
  let slashCommandBuffer = "";

  return (e: SessionKeyDownEventLike) => {
    if (isTextInputTarget(e.target)) {
      return;
    }
    const appPhaseNow = deps.getAppPhase();
    const paused = deps.getPaused();
    const seatPanel = deps.getSeatPanel();
    const gpuLost = deps.getGpuLost();
    const preRacePlaying = deps.getPreRacePlaying();

    // Every key down is noted, the ones the screens below take too: a driving key held as they close drives at once
    deps.physicalKeys.keyDown(
      e,
      seatPanel
        ? "seatPanel"
        : appPhaseNow !== "driving" || paused || gpuLost || preRacePlaying
          ? "menu"
          : "drive"
    );
    // The loading screen, title menu and setup own the keyboard outside the car
    if (appPhaseNow !== "driving") return;
    // GPU-loss notice owns the screen: block all driving shortcuts while gpuLost is true
    if (gpuLost) return;
    deps.unlockAudio();
    // polish:B any key skips the podium shot (not a key held over the line) and does nothing else
    if (deps.getPodiumPlaying()) {
      if (!e.repeat) deps.skipPodium();
      return;
    }
    // The pre-race show: Enter starts; Space or Backspace move it on a graphic, twice quickly to the start card (on
    // it, they start); Esc still pauses; nothing else drives under it
    if (preRacePlaying && !paused && !seatPanel && e.code !== "Escape") {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const start = e.code === "Enter" || e.code === "NumpadEnter";
      const skip = e.code === "Space" || e.code === "Backspace";
      if (start || skip) {
        e.preventDefault();
        if (!e.repeat) {
          if (start) deps.preRaceStartNow();
          else deps.preRacePress();
        }
      }
      return;
    }
    // The seat panel owns the keyboard while it is open (SeatPanel.tsx)
    if (seatPanel) return;
    const code = e.code;

    if (code === "Escape") {
      e.preventDefault();
      // A held Esc pauses once: its repeats would resume again, or unpause after closing a screen opened from pause
      if (!e.repeat) deps.togglePause();
      return;
    }
    if (paused) return;

    const keyLookup = deps.getKeyLookup();

    // Free camera mode: capture flight keys, R to reset near car, and [ / ] for FOV while keeping global hotkeys working
    if (deps.getFreeCamInteractive()) {
      // Honour a rebound freeCamera toggle key (e.g. Q, R, or Space) before capturing flight keys
      if (keyLookup.get(code) === "freeCamera") {
        e.preventDefault();
        if (!e.repeat) deps.toggleFreeCamera();
        return;
      }
      if (code === "KeyR") {
        e.preventDefault();
        if (!e.repeat) deps.resetFreeCamera();
        return;
      }
      if (code === "BracketLeft" || code === "BracketRight") {
        e.preventDefault();
        deps.adjustFreeCameraFov(code === "BracketLeft" ? -2 : 2);
        return;
      }
      if (deps.freeCamMoveCodes.has(code)) {
        e.preventDefault();
        deps.freeCamKeys.add(code);
        return;
      }
      // Alt is the slow-fly modifier in Free cam: never let Alt combos fall through to cockpit seat-nudge
      if (e.altKey) {
        e.preventDefault();
        return;
      }
    }

    // Alt + arrows, − / = (Page Up / Down) and [ / ] move the cockpit or dash view, saved for this car; Alt + 0 puts
    // it back. Nothing else sees a key pressed with Alt (the arrows don't drive, Alt + ← / → don't leave the page),
    // nor its repeats once Alt is let go before it. While an Alt key the player bound to a control is held, Alt is
    // that control and nothing else: it and the keys pressed with it drive as bound
    if ((code === "AltLeft" || code === "AltRight") && keyLookup.has(code)) deps.boundAltsHeld.add(code);
    const altNudges = e.altKey && deps.boundAltsHeld.size === 0;
    if (altNudges || deps.cameraNudgeCodes.has(code)) {
      e.preventDefault();
      const step = altNudges ? nudgeStepForKey(code) : undefined;
      if (step !== undefined) {
        deps.cameraNudgeCodes.add(code);
        deps.applyCameraNudge(step);
      }
      return;
    }

    // [ / ] narrow / widen the onboard FOV live, unless the player bound those keys to a control
    // In the cockpit and dash views they set this car's FOV for the view (the seat panel's FOV row); elsewhere the
    // base FOV every car shares
    if ((code === "BracketLeft" || code === "BracketRight") && !keyLookup.has(code)) {
      deps.adjustOnboardFov(code === "BracketLeft" ? -1 : 1);
      return;
    }

    const replayActive = deps.getReplayActive();
    const watching = deps.getWatching();

    // Support typing "/boost" anywhere to latch 350kW MGU-K + 425kW ICE Overboost ("/" starts it unless a control
    // is bound to that key)
    if (!replayActive && !watching && e.key && e.key.length === 1) {
      if (e.key === "/" && !keyLookup.has(code)) {
        slashCommandBuffer = "/";
        return;
      } else if (slashCommandBuffer.startsWith("/")) {
        slashCommandBuffer = (slashCommandBuffer + e.key.toLowerCase()).slice(-6);
        if (slashCommandBuffer === "/boost") {
          // Latches on (never off), and only when the car grants the override
          deps.activateSlashBoost();
          slashCommandBuffer = "";
          return;
        }
        if ("/boost".startsWith(slashCommandBuffer)) {
          return;
        } else {
          slashCommandBuffer = "";
        }
      }
    }

    const action = keyLookup.get(code);
    if (!action) return;
    // The tow's key is held, not tapped (car-recovery.ts): the frame loop reads it while the prompt offers the tow
    if (action === "towToPit") {
      e.preventDefault();
      if (isSessionActionAllowed(action, { replayActive, watching, gpuLost })) deps.addTowKey(code);
      return;
    }
    // Prevent browser built-in shortcuts (F7 caret browsing; Space or Enter activating a focused HUD button, Space
    // scrolling, Tab moving the focus, and arrows scrolling while actively driving or spectating — never intercepting
    // ReplayBar, RaceResults, or open dialogs/menus). Must run before `isSessionActionAllowed` so blocked spectator
    // keys still suppress browser defaults.
    const inOverlayNav = isTargetInOverlayNav(e.target);
    if (
      action === "freeCamera" ||
      /^F\d+$/.test(code) ||
      (!replayActive &&
        !deps.getCoolDownActive() &&
        !inOverlayNav &&
        (code === "Space" || code === "Tab" || code === "Enter" || code.startsWith("Arrow")))
    ) {
      e.preventDefault();
    }
    if (!isSessionActionAllowed(action, { replayActive, watching, gpuLost })) return;
    // The MFD's dials (#561): each press, its repeats too, steps the MFD as a held D-pad does. A dial's original key
    // (− = , .) is the MFD's own to read, by the character typed (dialForCharacter in MultiPageMfd), as it always was
    if (isMfdDialKey(action)) {
      if (code !== ORIGINAL_MFD_DIALS[action].code) deps.dispatchMfdDial(action);
      return;
    }
    // The camera key: a tap changes the view (on release), held it opens the seat panel (no seat panel during replay or watching)
    if (action === "camera") {
      if (replayActive || watching) {
        if (!e.repeat) deps.cycleCamera();
        return;
      }
      if (!e.repeat) deps.startCameraHold();
      return;
    }
    // Held controls ignore auto-repeat anyway; toggles must not flicker while a key is held
    if (isHeldKeyAction(action)) return deps.holdKey(action);
    if (action === "shiftUp") deps.setGearUpHeld();
    // Held controls ignore auto-repeat anyway; one-shot actions must not flicker while a key is held
    if (e.repeat) return;
    deps.runAction(action);
  };
}
