/**
 * Shared keyboard shortcut eligibility guards and session-mode action allowlists.
 *
 * Keeps HUD/MFD shortcuts out of editable controls, browser modifier combos (while allowing
 * Ctrl when a ControlLeft/ControlRight key bound to a driving control is held), and active
 * modal dialogs/popups, and keeps live session actions gated during GPU-loss notices, replays,
 * and spectator views while preserving bound Ctrl/Alt driving controls, non-modal notices, and
 * range sliders.
 */

import { dialForCharacter, type KeyAction, type KeyBindings, type MfdDialKey } from "./bindings";
import { isMetaKeyCode, isTextInputTarget } from "./held-keys";
import type { MfdPress } from "./mfd-tabs";

/**
 * Active modal dialogs and popup menus that own keyboard navigation while open.
 * Non-modal notices with `aria-modal="false"` (e.g. BrowserAdviceNotice, SeatPanel) and
 * collapsed/un-modal toasts (e.g. LapSummary) intentionally do not match this selector.
 */
export const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [role="listbox"], [role="menu"]';

export const CTRL_CODES: ReadonlySet<string> = new Set(["ControlLeft", "ControlRight"]);
export const isCtrlKeyCode = (code: string): boolean => CTRL_CODES.has(code);

/**
 * Tracks ControlLeft/ControlRight keys currently held that the player bound to a driving control,
 * mirroring `boundAltsHeld` in drive-session.ts. While one is held, HUD/MFD shortcuts do not drop
 * events solely because `e.ctrlKey` is true.
 */
export class BoundCtrlTracker {
  private readonly heldCodes = new Set<string>();

  keyDown(code: string, lookup: ReadonlyMap<string, KeyAction>): void {
    if (isCtrlKeyCode(code) && lookup.has(code)) this.heldCodes.add(code);
  }

  keyUp(code: string): void {
    if (isMetaKeyCode(code)) this.heldCodes.clear();
    else this.heldCodes.delete(code);
  }

  syncBindings(lookup: ReadonlyMap<string, KeyAction>): void {
    for (const code of this.heldCodes) {
      if (!lookup.has(code)) this.heldCodes.delete(code);
    }
  }

  clear(): void {
    this.heldCodes.clear();
  }

  get held(): boolean {
    return this.heldCodes.size > 0;
  }
}

/** Minimal event shape read by the keyboard guards (works with DOM KeyboardEvent and unit-test mocks) */
export interface KeyboardGuardEventLike {
  defaultPrevented: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  target: EventTarget | null;
}

/** Minimal document shape read by the keyboard guards (defaults to global `document` in browsers) */
export interface KeyboardGuardDocumentLike {
  activeElement?: EventTarget | null;
  querySelector(selectors: string): Element | null;
}

export interface KeyboardShortcutGuardOptions {
  /** True when a ControlLeft/ControlRight key bound to a driving control is currently held */
  boundCtrlHeld?: boolean;
}

function defaultDocument(): KeyboardGuardDocumentLike | null {
  return typeof document !== "undefined" ? document : null;
}

/** Returns true when an active modal dialog, alertdialog, listbox, or menu popup is open in the DOM */
export function hasBlockingOverlay(doc: KeyboardGuardDocumentLike | null = defaultDocument()): boolean {
  if (!doc) return false;
  return doc.querySelector(BLOCKING_OVERLAY_SELECTOR) !== null;
}

/**
 * Shared eligibility guard for HUD/MFD keyboard shortcuts.
 * Rejects prevented events, Meta combos, unbound Ctrl combos (when `boundCtrlHeld` is not true),
 * editable controls (`isTextInputTarget`), and active modal dialogs/popups.
 * Does not reject `altKey` so callers can handle Alt combos explicitly.
 */
export function isKeyboardShortcutEligible(
  e: KeyboardGuardEventLike,
  doc: KeyboardGuardDocumentLike | null = defaultDocument(),
  options?: KeyboardShortcutGuardOptions
): boolean {
  if (e.defaultPrevented) return false;
  if (e.metaKey) return false;
  if (e.ctrlKey && !options?.boundCtrlHeld) return false;
  if (isTextInputTarget(e.target)) return false;
  if (doc && isTextInputTarget(doc.activeElement)) return false;
  if (hasBlockingOverlay(doc)) return false;
  return true;
}

/** Actions allowed while replay playback is active (restart/flyingLap exit replay and reset cleanly) */
export const REPLAY_ALLOWED_ACTIONS: ReadonlySet<KeyAction> = new Set([
  "camera",
  "freeCamera",
  "tvCamera",
  "racingLine",
  "mute",
  "nextTrack",
  "replay",
  "restart",
  "flyingLap",
]);

/** Actions allowed while spectating (watching) a session */
export const WATCHING_ALLOWED_ACTIONS: ReadonlySet<KeyAction> = new Set([
  "camera",
  "freeCamera",
  "tvCamera",
  "racingLine",
  "mute",
  "nextTrack",
  "hud",
  "board",
  "mfd",
  "mfdPage",
  "mfdUp",
  "mfdDown",
  "mfdPrev",
  "mfdNext",
  "gtSimList",
]);

export interface SessionActionMode {
  replayActive: boolean;
  watching: boolean;
  gpuLost?: boolean;
}

/** Enforces mode-based action allowlists during GPU loss, replay playback, and spectator viewing */
export function isSessionActionAllowed(action: KeyAction, mode: SessionActionMode): boolean {
  if (mode.gpuLost) return false;
  if (mode.replayActive) return REPLAY_ALLOWED_ACTIONS.has(action);
  if (mode.watching) return WATCHING_ALLOWED_ACTIONS.has(action);
  return true;
}

const MFD_DIAL_TO_PRESS: Record<MfdDialKey, MfdPress> = {
  mfdUp: "up",
  mfdDown: "down",
  mfdPrev: "left",
  mfdNext: "right",
};

/**
 * Resolves an MFD keyboard shortcut (`,`, `.`, `-`, `=` and shifted equivalents, respecting the
 * player's current MFD dial bindings via `dialForCharacter` when `options.keys` is provided) only
 * when the HUD is live, Alt is not held (Alt combos nudge the camera), and the shared keyboard
 * guard allows it.
 */
export function resolveMfdKeyPress(
  e: KeyboardGuardEventLike & { key: string; code?: string; altKey: boolean },
  hudMode: "live" | "results" | "hidden",
  doc: KeyboardGuardDocumentLike | null = defaultDocument(),
  options?: KeyboardShortcutGuardOptions & { keys?: KeyBindings }
): MfdPress | null {
  if (hudMode !== "live" || e.altKey || !isKeyboardShortcutEligible(e, doc, options)) return null;
  if (options?.keys) {
    const dial = dialForCharacter(options.keys, e.key, e.code ?? "");
    return dial ? MFD_DIAL_TO_PRESS[dial] : null;
  }
  if (e.key === "," || e.key === "<") return "left";
  if (e.key === "." || e.key === ">") return "right";
  if (e.key === "-" || e.key === "_") return "down";
  if (e.key === "=" || e.key === "+") return "up";
  return null;
}
