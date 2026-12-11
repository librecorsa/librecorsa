"use client";

import { useEffect, useRef } from "react";
import { tabStops } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";

export interface DialogFocusTrapOptions {
  /** Whether the focus trap is active (default `true`). */
  enabled?: boolean;
  /**
   * How Escape is handled when this dialog is topmost:
   * - `"dismiss"` (default): prevents default, stops immediate propagation, and invokes `onEscape`.
   * - `"block"`: prevents default and stops immediate propagation without dismissing (e.g. fatal overlays).
   * - `"ignore"`: leaves Escape to another handler (e.g. `useFocusNav` step-back navigation).
   */
  escape?: "dismiss" | "block" | "ignore";
  /** Invoked on Escape when `escape` is `"dismiss"`. */
  onEscape?: () => void;
  /**
   * Move initial focus into the container on open (default `true`).
   * Preserves focus already inside the container (e.g. `autoFocus` fields), then prefers `[data-nav-default]`,
   * `[data-modal-close]`, or the first `tabStops()` element.
   */
  initialFocus?: boolean;
  /**
   * Restore focus to the opener (or nearest surviving control in its `data-nav-zone`) on close/unmount
   * (default `true`). Pass a callback to decide dynamically at close time (e.g. outside pointer clicks).
   */
  restoreFocus?: boolean | (() => boolean);
  /** Explicit opener element to restore focus to instead of `document.activeElement` captured on open. */
  returnFocusTo?: HTMLElement | null;
  /** Optional key that re-runs initial focus when it changes while open (e.g. notice kind switches). */
  focusKey?: string | number;
}

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';
// Not a text field: focusing one on fallback would raise a touch screen's virtual keyboard
const FALLBACK_CONTROL_SELECTOR =
  'button:not([disabled]):not([data-card-reset]), input:not([disabled]):is([type="checkbox"], [type="radio"], [type="range"]), select:not([disabled])';

/**
 * Shared keyboard focus trap and dialog stacking hook built on `tabStops()`.
 *
 * - Cycles Tab / Shift+Tab exclusively over visible, enabled, non-inert Tab stops returned by `tabStops()`,
 *   with `compareDocumentPosition` fallback when focus sits on a `tabIndex={-1}` roving element.
 * - Respects topmost `[role="dialog"], [role="alertdialog"]` stacking order so nested dialogs (such as
 *   `RecordPopover` opened inside a `Modal`) own Tab and Escape without conflict.
 * - Coexists with `useFocusNav` and `isMenuNavSuspended()` so arrow keys, gamepads, and key-capture
 *   prompts keep working without duplicate Escape handling.
 * - Restores focus on close to the triggering control or the nearest surviving control in its `data-nav-zone`.
 */
export function useDialogFocusTrap(
  containerRef: React.RefObject<HTMLElement | null>,
  options: DialogFocusTrapOptions = {},
): void {
  const {
    enabled = true,
    escape = "dismiss",
    initialFocus = true,
    focusKey,
  } = options;

  const optsRef = useRef(options);
  optsRef.current = options;

  // Capture what held focus at render time as the dialog opens: by the time effects run, an `autoFocus`
  // field inside the dialog may already have taken focus, and close must return to the opener instead.
  const openerRef = useRef<HTMLElement | null>(null);
  const wasEnabled = useRef(false);
  if (enabled && !wasEnabled.current && typeof document !== "undefined") {
    openerRef.current = options.returnFocusTo ?? (document.activeElement as HTMLElement | null);
  }
  wasEnabled.current = enabled;

  // Initial focus (and optional re-focus when `focusKey` changes while mounted)
  useEffect(() => {
    if (!enabled || !initialFocus) return;
    const raf = requestAnimationFrame(() => {
      const root = containerRef.current;
      if (!root) return;
      // Preserve focus already inside the dialog (e.g. an `autoFocus` input)
      const active = document.activeElement;
      if (active && active !== root && root.contains(active)) return;
      const stops = tabStops(root);
      const target =
        stops.find((el) => el.hasAttribute("data-nav-default")) ??
        root.querySelector<HTMLElement>("[data-nav-default]") ??
        stops.find((el) => el.hasAttribute("data-modal-close")) ??
        root.querySelector<HTMLElement>("[data-modal-close]") ??
        stops[0] ??
        null;
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [enabled, initialFocus, focusKey, containerRef]);

  // Capture-phase Tab / Escape handling and focus restoration on close/unmount
  useEffect(() => {
    if (!enabled) return;
    const before = optsRef.current.returnFocusTo ?? openerRef.current ?? (document.activeElement as HTMLElement | null);
    // Ancestor boxes around the opener, nearest first, up to its `data-nav-zone`: fallback if the opener
    // disappears or becomes disabled before the dialog closes.
    const around: HTMLElement[] = [];
    for (let el = before?.parentElement ?? null; el && el !== document.body; el = el.parentElement) {
      around.push(el);
      if (el.hasAttribute("data-nav-zone")) break;
    }

    const onKey = (e: KeyboardEvent) => {
      if (isMenuNavSuspended()) return;
      const root = containerRef.current;
      if (!root) return;

      // Only the topmost mounted dialog owns Tab and Escape
      const dialogs = document.querySelectorAll(DIALOG_SELECTOR);
      const top = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
      const selfDialog = root.matches(DIALOG_SELECTOR) ? root : root.querySelector(DIALOG_SELECTOR);
      if (top && selfDialog && top !== selfDialog) return;

      if (e.key === "Escape") {
        const mode = optsRef.current.escape ?? "dismiss";
        if (mode === "ignore") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (mode === "dismiss") optsRef.current.onEscape?.();
        return;
      }

      if (e.key !== "Tab") return;
      e.stopImmediatePropagation();
      const items = tabStops(root);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const active = document.activeElement;
      let i = items.indexOf(active as HTMLElement);
      // Focus sitting on a roving `tabIndex={-1}` element inside the container: step from its document position
      if (i === -1 && active && root.contains(active)) {
        const after = items.findIndex((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        i = after === -1 ? items.length : after;
        if (!e.shiftKey) i -= 1;
      }
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === -1 || i >= items.length - 1 ? 0 : i + 1;
      items[next].focus();
    };

    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const restoreOpt = optsRef.current.restoreFocus ?? true;
      const shouldRestore = typeof restoreOpt === "function" ? restoreOpt() : restoreOpt;
      if (!shouldRestore) return;
      const target = optsRef.current.returnFocusTo ?? before;
      if (target?.isConnected && !(target as HTMLButtonElement).disabled) {
        target.focus({ preventScroll: true });
        return;
      }
      for (const box of around) {
        if (!box.isConnected) continue;
        const next = box.querySelector<HTMLElement>(FALLBACK_CONTROL_SELECTOR);
        if (next) {
          next.focus({ preventScroll: true });
          return;
        }
      }
    };
  }, [enabled, containerRef]);
}
