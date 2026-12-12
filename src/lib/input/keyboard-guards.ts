/**
 * Shared keyboard shortcut eligibility guards and session-mode action allowlists.
 *
 * Keeps HUD/MFD shortcuts out of editable controls, browser modifier combos, and active modal
 * dialogs/popups, and keeps live session actions gated during GPU-loss notices, replays, and
 * spectator views while preserving bound Ctrl/Alt driving controls, non-modal notices, and
 * range sliders.
 */

import type { KeyAction } from "./bindings";
import type { MfdPress } from "./mfd-tabs";

/**
 * Active modal dialogs and popup menus that own keyboard navigation while open.
 * Non-modal notices with `aria-modal="false"` (e.g. BrowserAdviceNotice, SeatPanel) and
 * collapsed/un-modal toasts (e.g. LapSummary) intentionally do not match this selector.
 */
export const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [role="listbox"], [role="menu"]';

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

interface EditableTargetLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

/**
 * Returns true when `target` is an editable form control or contentEditable region:
 * `HTMLInputElement` (excluding `type="range"`), `HTMLTextAreaElement`, `HTMLSelectElement`,
 * or an element with `isContentEditable === true`.
 */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;

  if (typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement) {
    return target.type !== "range";
  }
  if (typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement) {
    return true;
  }
  if (typeof HTMLSelectElement !== "undefined" && target instanceof HTMLSelectElement) {
    return true;
  }
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }

  const el = target as EditableTargetLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT") return el.type !== "range";
  return tag === "TEXTAREA" || tag === "SELECT";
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
 * Rejects prevented events, Ctrl/Meta combos, editable controls, and active modal dialogs/popups.
 * Does not reject `altKey` so callers can handle Alt combos explicitly.
 */
export function isKeyboardShortcutEligible(
  e: KeyboardGuardEventLike,
  doc: KeyboardGuardDocumentLike | null = defaultDocument()
): boolean {
  if (e.defaultPrevented) return false;
  if (e.ctrlKey || e.metaKey) return false;
  if (isEditableTarget(e.target)) return false;
  if (doc && isEditableTarget(doc.activeElement)) return false;
  if (hasBlockingOverlay(doc)) return false;
  return true;
}

/** Actions allowed while replay playback is active (restart/flyingLap exit replay and reset cleanly) */
export const REPLAY_ALLOWED_ACTIONS: ReadonlySet<KeyAction> = new Set([
  "camera",
  "freeCamera",
  "tvCamera",
  "mute",
  "replay",
  "restart",
  "flyingLap",
]);

/** Actions allowed while spectating (watching) a session */
export const WATCHING_ALLOWED_ACTIONS: ReadonlySet<KeyAction> = new Set([
  "camera",
  "freeCamera",
  "tvCamera",
  "mute",
  "hud",
  "board",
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

/**
 * Resolves an MFD keyboard shortcut (`,`, `.`, `-`, `=` and shifted equivalents) only when the HUD is
 * live, Alt is not held (Alt combos nudge the camera), and the shared keyboard guard allows it.
 */
export function resolveMfdKeyPress(
  e: KeyboardGuardEventLike & { key: string; altKey: boolean },
  hudMode: "live" | "results" | "hidden",
  doc: KeyboardGuardDocumentLike | null = defaultDocument()
): MfdPress | null {
  if (hudMode !== "live" || e.altKey || !isKeyboardShortcutEligible(e, doc)) return null;
  if (e.key === "," || e.key === "<") return "left";
  if (e.key === "." || e.key === ">") return "right";
  if (e.key === "-" || e.key === "_") return "down";
  if (e.key === "=" || e.key === "+") return "up";
  return null;
}
