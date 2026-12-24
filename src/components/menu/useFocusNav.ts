"use client";

import { useEffect, useRef } from "react";
import { connectedPads, createDirectionTrack, menuNavState, type DirectionTrack, type PadLike } from "@/lib/input/menu-gamepad";
import { nearestToBox, OPPOSITE, pickTarget, type NavDir, type NavItem } from "./nav-geometry";
import { isMenuNavSuspended, padKey } from "./useMenuNav";
import { currentInputMode, notePadInput } from "./input-mode";
import { focusOnHover, isTextEntry, restPointer } from "./focus-hover";
// The one selector of what can hold the focus, shared with the kit's dialogs and popovers (their Tab trap)
import { FOCUSABLE } from "@/components/ui/focusable";
import { queueUiSound } from "@/components/ui/sound/useUiSound";
import { sliderStepSize } from "@/components/ui/held-step";
export { focusOnHover };

/**
 * Spatial focus navigation for a whole menu screen: the D-pad, left stick and arrow keys move the
 * real DOM focus to the nearest control in that direction, Ⓐ / Enter presses it, Ⓑ / Esc goes back,
 * LB / RB (or Q / E) switch tabs and Menu is the screen's main action. Sliders and drop-downs take
 * left / right as value changes. Every button, toggle and slider inside `root` is reachable without
 * any per-control wiring.
 *
 * A direction goes to what is next that way on screen (nav-geometry.ts): in line inside the same group first, then the
 * next group; the opposite press comes back. A held direction stays inside its group.
 *
 * Zones: put `data-nav-zone` on a group (the menu rail, a tab strip, a panel). A move into one lands on the nearest
 * control, except a tab strip, a segmented row and a group marked `data-nav-enter` ("choice", or "in-view" for a grid),
 * which are entered on what they are set to. `focusZone()` jumps to a zone (used by Back), on the control focused there
 * last, else its `data-nav-default`, else its first control.
 */
export interface FocusNavOptions {
  enabled?: boolean;
  /** Ⓑ / Esc (Backspace too) */
  onBack?: () => void;
  /** Menu / Start */
  onStart?: () => void;
  /** LB / Q */
  onPrevTab?: () => void;
  /** RB / E */
  onNextTab?: () => void;
  /** Y (pad) / Y (key): the screen's one extra action, such as search in Settings */
  onAlt?: () => void;
  /** Esc calls onBack (off where another handler owns Esc); Backspace always does */
  keyboardBack?: boolean;
  /** Focus a control when the screen opens (default true) */
  autoFocus?: boolean;
  /**
   * Delete / pad X put the focused setting row back to its default (its `[data-row-reset]` button). Off by default:
   * only Settings asks for it, so X and Delete do nothing in the Garage, first-run setup and the other menus.
   */
  rowReset?: boolean;
}

export type Dir = NavDir;

const REPEAT_DELAY_MS = 360;
const REPEAT_RATE_MS = 110;

const lastInZone = new WeakMap<Element, HTMLElement>();
/** Room (px) kept between the control the cursor lands on and the edge of the box that scrolls it */
const SCROLL_ROOM = 20;
/** How long (ms) the focus may be nowhere before the cursor comes back: a screen puts its own back sooner */
const LOST_MS = 200;
/** Moves the opposite press can walk back */
const TRAIL_MAX = 32;

const DIRS: readonly Dir[] = ["up", "down", "left", "right"];

/** Where the focus was when the held direction was first pushed */
let pushFrom: Element | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.repeat && e.code.startsWith("Arrow")) pushFrom = document.activeElement;
    },
    { capture: true },
  );
}
/** The held direction was pushed inside `box`: one that only arrived there changes no value */
export const pushStartedIn = (box: Element): boolean => Boolean(pushFrom && box.contains(pushFrom));

/** Left / right on it changes a value */
const takesValue = (el: Element): boolean =>
  el instanceof HTMLSelectElement ||
  (el instanceof HTMLInputElement && el.type === "range") ||
  el.getAttribute("role") === "radio";

const sameControl = (a: Element | null, b: Element): boolean => {
  if (a === b) return true;
  const row = b.closest('[role="radiogroup"]');
  return Boolean(a && row?.contains(a));
};

/** One reading per pad and frame, shared by every screen listening */
const padFrames = new Map<string, { track: DirectionTrack; at: number; state: boolean[] | null }>();
function padState(pad: PadLike, key: string, t: number): boolean[] | null {
  let frame = padFrames.get(key);
  if (!frame) padFrames.set(key, (frame = { track: createDirectionTrack(), at: -1, state: null }));
  if (frame.at !== t) {
    frame.at = t;
    frame.state = menuNavState(pad, frame.track, t);
  }
  return frame.state;
}

/**
 * The enabled screens, oldest first. Only the newest takes input: a screen opened over another (controls over the
 * pause menu, say) must not have one press drive both. Closing it hands input back to the one below.
 */
const owners: object[] = [];

/**
 * Back steps owned by a part of a screen (a browser's detail pane → its grid → closing it), asked before the screen's
 * own onBack: the newest first, and the first that returns true has handled Ⓑ / Esc. Each checks where the focus is
 * itself, so one only acts while the player is inside it.
 */
const backHandlers: (() => boolean)[] = [];

function interceptBack(): boolean {
  for (let i = backHandlers.length - 1; i >= 0; i--) if (backHandlers[i]()) return true;
  return false;
}

/**
 * Moves owned by a part of a screen that knows its own layout better than the nearest-box search (a card grid walks
 * row by row). Asked newest first before the spatial move; true = handled. Each checks the focus is its own.
 */
const moveHandlers: ((dir: Dir) => boolean)[] = [];

/** Registers a move override (see `moveHandlers`) while mounted */
export function useMoveHandler(handler: (dir: Dir) => boolean): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const fn = (dir: Dir) => ref.current(dir);
    moveHandlers.push(fn);
    return () => {
      const i = moveHandlers.lastIndexOf(fn);
      if (i >= 0) moveHandlers.splice(i, 1);
    };
  }, []);
}

/** Registers a back step (see `backHandlers`) while mounted and `enabled` */
export function useBackHandler(handler: () => boolean, enabled = true): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const fn = () => ref.current();
    backHandlers.push(fn);
    return () => {
      const i = backHandlers.lastIndexOf(fn);
      if (i >= 0) backHandlers.splice(i, 1);
    };
  }, [enabled]);
}

/**
 * Page turns owned by a list that comes in pages (a board of lap times): LT / RT on a pad, Z / C or Page Up / Page Down
 * on the keys. LB / RB and Q / E stay the screen's tabs. Asked newest first, and only by the screen whose root holds
 * the list (an open drop-down's own navigation never turns the page under it); true = handled.
 */
const pageHandlers: { el: () => HTMLElement | null; turn: (step: 1 | -1) => boolean }[] = [];

/** Registers a page turn (see `pageHandlers`) for the list in `ref` while mounted and `enabled` */
export function usePageHandler(ref: React.RefObject<HTMLElement | null>, handler: (step: 1 | -1) => boolean, enabled = true): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const entry = { el: () => ref.current, turn: (step: 1 | -1) => handlerRef.current(step) };
    pageHandlers.push(entry);
    return () => {
      const i = pageHandlers.lastIndexOf(entry);
      if (i >= 0) pageHandlers.splice(i, 1);
    };
  }, [enabled, ref]);
}


/** A part the cursor can land on: not skipped, and not at tabindex -1 unless it is a roving option of a group */
const landable = (el: HTMLElement): boolean =>
  !el.closest("[data-nav-skip]") &&
  (el.tabIndex >= 0 || ["radio", "tab", "option"].includes(el.getAttribute("role") ?? ""));

/**
 * The box a control is seen as: the control alone in a settings row is the whole row (`data-setting-row`), so the
 * D-pad treats the row as the target; a visually-hidden input inside a label is the label. A row holding more than
 * one control the cursor can land on (a segmented row) keeps each control's own box, or they would share one box and
 * could not be told apart. A reset button is skipped by the cursor, so it does not count.
 */

function boxOf(el: HTMLElement): DOMRect {
  const row = el.closest("[data-setting-row]");
  // Counted as the cursor sees the row, so a reset button appearing beside a changed value does not change the box
  if (row && Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(landable).length === 1) {
    return row.getBoundingClientRect();
  }
  const r = el.getBoundingClientRect();
  if (r.width <= 2 || r.height <= 2) {
    const label = el.closest("label");
    if (label) return label.getBoundingClientRect();
  }
  return r;
}

function visible(el: HTMLElement): boolean {
  if (el.closest("[inert], [aria-hidden='true'], [data-nav-skip]")) return false;
  const box = boxOf(el);
  if (box.width === 0 && box.height === 0) return false;
  const check = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
  if (check && !check.call(el.closest("label") ?? el, { visibilityProperty: true, opacityProperty: false })) return false;
  return true;
}

export function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
}

/**
 * What the Tab key itself stops on inside `root`, in order: shown, not inert, and not at tabindex -1 (a roving
 * option). Unlike `focusables`, it keeps parts the arrows skip (`data-nav-skip`), which Tab still reaches.
 */
export function tabStops(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.tabIndex < 0 || el.closest("[inert], [aria-hidden='true']")) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const check = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    return !check || check.call(el.closest("label") ?? el, { visibilityProperty: true, opacityProperty: false });
  });
}

/** A remembered control can still take the focus: still there, shown, and not disabled since (greyed out mid-capture) */
const canResume = (el: HTMLElement | undefined): el is HTMLElement =>
  Boolean(el && el.isConnected && !el.matches(":disabled") && visible(el));

function focusEl(el: HTMLElement): void {
  (el.focus as (o?: { preventScroll?: boolean; focusVisible?: boolean }) => void)({ preventScroll: true, focusVisible: true });
  reveal(el);
}

/** Scrolls a control wholly into view with some room, clear of a bar pinned over the foot of its box */
function reveal(el: Element): void {
  const target = el.closest("label") ?? el;
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  for (let box = target.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight + 1) continue;
    const { overflowY } = getComputedStyle(box);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const r = target.getBoundingClientRect();
    const c = box.getBoundingClientRect();
    let floor = c.bottom;
    for (const bar of box.querySelectorAll("[data-nav-pinned]")) {
      const b = bar.getBoundingClientRect();
      if (b.height && !bar.contains(target)) floor = Math.min(floor, b.top);
    }
    if (r.height + SCROLL_ROOM * 2 > floor - c.top) continue;
    const below = r.bottom + SCROLL_ROOM - floor;
    const above = c.top + SCROLL_ROOM - r.top;
    if (below > 0) box.scrollTop += below;
    else if (above > 0) box.scrollTop -= above;
  }
}

/** What a group is set to: the open tab or section, the chosen card */
const CHOICE = '[aria-selected="true"], [aria-current]:not([aria-current="false"]), [data-rail-chosen], [aria-pressed="true"]';

/** A tab strip or segmented row, with what marks the option it is set to */
const STRIPS = [
  ['[role="tablist"]', "aria-selected"],
  ['[role="radiogroup"]', "aria-checked"],
] as const;

/** The option a strip round `el` is set to, if there is one and `from` is not in it already */
function chosenIn(el: Element, from: Element | null): HTMLElement | null {
  for (const [selector, mark] of STRIPS) {
    const strip = el.closest(selector);
    if (!strip || strip.contains(from)) continue;
    const chosen = focusables(strip).find((e) => e.getAttribute(mark) === "true");
    if (chosen) return chosen;
  }
  return null;
}

/**
 * The control a zone (or the root) starts on: its last focus, else its marked default, else what a rail is set to,
 * else its first control (a strip on what it is set to), never a switch further down that happens to be on
 */
function entryOf(zone: Element): HTMLElement | null {
  const last = lastInZone.get(zone);
  if (canResume(last) && zone.contains(last)) return last;
  const items = focusables(zone);
  const marked =
    items.find((e) => e.hasAttribute("data-nav-default")) ??
    (zone.hasAttribute("data-nav-enter") ? items.find((e) => e.matches(CHOICE)) : undefined);
  if (marked) return marked;
  return items.length ? (chosenIn(items[0], null) ?? items[0]) : null;
}

/** Wholly shown inside the box that scrolls it (else the screen) */
function inView(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  const box = el.closest("[data-nav-scroll]")?.getBoundingClientRect();
  return r.top >= Math.max(0, box?.top ?? 0) - 1 && r.bottom <= Math.min(window.innerHeight, box?.bottom ?? window.innerHeight) + 1;
}

/**
 * Where a move lands: on the control it reached, except where the current choice is what one expects. A tab strip and a
 * segmented row are entered on what they are set to, and so is a group marked `data-nav-enter`: "choice" (a rail), or
 * "in-view" (a grid, only while its chosen card can be seen).
 */
function landingFor(target: HTMLElement, active: HTMLElement, root: Element): HTMLElement {
  const chosen = chosenIn(target, active);
  if (chosen) return chosen;
  const zone = target.closest<HTMLElement>("[data-nav-enter]");
  if (zone && root.contains(zone) && !zone.contains(active)) {
    const items = focusables(zone);
    const grid = zone.dataset.navEnter === "in-view";
    const chosen = items.find((e) => e.matches(CHOICE)) ?? (grid ? items.find((e) => e.hasAttribute("data-nav-default")) : undefined);
    if (chosen && (!grid || inView(chosen))) return chosen;
  }
  return target;
}

/** Moves the focus into a zone (by its `data-nav-zone` name) inside `root` */
export function focusZone(root: Element | null, name: string): boolean {
  const zone = root?.querySelector(`[data-nav-zone="${name}"]`);
  const el = zone ? entryOf(zone) : null;
  if (!el) return false;
  focusEl(el);
  return true;
}

/** True when the focus is inside the named zone */
export function focusInZone(root: Element | null, name: string): boolean {
  const zone = root?.querySelector(`[data-nav-zone="${name}"]`);
  return Boolean(zone && document.activeElement && zone.contains(document.activeElement));
}

/**
 * A control scrolled wholly out of its `data-nav-scroll` box (a card grid that scrolls on its own) is no target from
 * outside that box: it would be picked for its hidden position, behind the header above the grid.
 */
function scrolledAway(el: HTMLElement, from: Element): boolean {
  const box = el.closest("[data-nav-scroll]");
  if (!box || box.contains(from)) return false;
  const b = boxOf(el);
  const c = box.getBoundingClientRect();
  return b.bottom <= c.top || b.top >= c.bottom || b.right <= c.left || b.left >= c.right;
}

/** The groups round a control, outermost first */
function zonesOf(el: Element, root: Element): Element[] {
  const zones: Element[] = [];
  for (let z = el.closest("[data-nav-zone]"); z && z !== root && root.contains(z); z = z.parentElement?.closest("[data-nav-zone]") ?? null) {
    zones.unshift(z);
  }
  return zones;
}

function navItem(el: HTMLElement, root: Element): NavItem<HTMLElement> {
  const row = el.closest("[data-setting-row]");
  return { ref: el, box: boxOf(el), zones: zonesOf(el, root), row: row ? { key: row, box: row.getBoundingClientRect() } : undefined };
}

/** The control among `items` a direction leads to from `from`, by the shared rules (nav-geometry.ts) */
export function nextAmong(from: HTMLElement, items: HTMLElement[], dir: Dir, root: Element): HTMLElement | null {
  return pickTarget(navItem(from, root), items.map((el) => navItem(el, root)), dir)?.ref ?? null;
}

/** Sets a form control's value so React's onChange fires */
function setNativeValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Left / right on a slider or drop-down changes its value; returns true when it did */
/**
 * Puts the focused setting back to its default: presses the row's own reset button (`[data-row-reset]` inside the
 * `[data-setting-row]` the focus is in). The button is kept out of the cursor's path, so left / right on a row only
 * ever change its value; Delete or Ⓧ is how keys and a pad reach it. False when the row has nothing to reset.
 */
function resetRow(): boolean {
  const reset = document.activeElement?.closest("[data-setting-row]")?.querySelector<HTMLElement>("[data-row-reset]");
  if (!reset) return false;
  reset.click();
  return true;
}

function adjust(el: Element | null, dir: Dir, big: boolean, repeats: number): boolean {
  if (dir !== "left" && dir !== "right") return false;
  // A slider or list drawn right to left runs the other way on screen
  const rtl = el !== null && getComputedStyle(el).direction === "rtl";
  const sign = (dir === "right") !== rtl ? 1 : -1;
  if (el instanceof HTMLInputElement && el.type === "range") {
    const step = Number(el.step) || 1;
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    // The kit's Slider names its big step, and a held pad direction speeds up on it as a held key does; any other
    // range (a stepper) keeps one pace, a tenth of its way with the big modifier
    const own = Number(el.dataset.bigStep);
    const bigStep = own || step * Math.max(1, Math.round((max - min) / step / 10));
    const next = Math.min(max, Math.max(min, Number(el.value) + sign * sliderStepSize(own ? repeats : 0, big, step, bigStep)));
    const decimals = (String(step).split(".")[1] ?? "").length;
    setNativeValue(el, next.toFixed(decimals));
    return true;
  }
  if (el instanceof HTMLSelectElement) {
    const i = Math.min(el.options.length - 1, Math.max(0, el.selectedIndex + sign));
    if (i !== el.selectedIndex) setNativeValue(el, el.options[i].value);
    return true;
  }
  return false;
}

/** A control whose own arrow keys change its value: an arrow with nowhere to go must still not reach it */
const ownsArrows = (el: Element | null): boolean =>
  el instanceof HTMLSelectElement ||
  (el instanceof HTMLInputElement && (el.type === "range" || el.type === "number" || el.type === "radio"));

/**
 * A drop-down's list is open, so its arrow keys are the list's. Where the browser says so (`:open`), that is the answer.
 * Otherwise only Firefox matters: it sends a key pressed in the open list to the page too, where Chrome and Safari keep
 * those keys to the list (and a flag set here would stick: the Esc that closed the list never arrives). For Firefox a
 * flag follows it: a press on the control opens it, so do Space, F4 and Alt + up / down; picking, Esc, Enter, Tab or
 * leaving the control closes it.
 */
const openSelector = typeof CSS !== "undefined" && CSS.supports?.("selector(:open)");
const firefox = typeof navigator !== "undefined" && /\bFirefox\//.test(navigator.userAgent);
let pickerOpen = false;
const listOpen = (el: HTMLSelectElement): boolean => (openSelector ? el.matches(":open") : firefox && pickerOpen);
if (typeof window !== "undefined" && !openSelector && firefox) {
  const onSelect = (e: Event) => e.target instanceof HTMLSelectElement;
  window.addEventListener("pointerdown", (e) => void (pickerOpen = onSelect(e)), { capture: true, passive: true });
  window.addEventListener(
    "keydown",
    (e) => {
      if (!onSelect(e)) return;
      if (e.code === "Escape" || e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Tab") pickerOpen = false;
      else if (e.code === "Space") pickerOpen = true;
      else if (e.code === "F4" || (e.altKey && (e.code === "ArrowDown" || e.code === "ArrowUp"))) pickerOpen = !pickerOpen;
    },
    { capture: true },
  );
  for (const type of ["change", "focusout"] as const) {
    window.addEventListener(type, (e) => void (onSelect(e) && (pickerOpen = false)), { capture: true });
  }
}

/** Scrolls the nearest box that can scroll that way (the stick has no native scrolling to fall back on) */
export function scrollPast(from: Element | null, dir: "up" | "down"): void {
  for (let el = from; el && el !== document.documentElement; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const room = dir === "down" ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
    if (room < 1) continue;
    // About an arrow key's own pace while the stick is held (a step every repeat)
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ top: (dir === "down" ? 1 : -1) * Math.min(room, 120), behavior: still ? "auto" : "smooth" });
    return;
  }
}

export function useFocusNav(rootRef: React.RefObject<HTMLElement | null>, options: FocusNavOptions = {}) {
  const ref = useRef(options);
  ref.current = options;
  const enabled = options.enabled ?? true;

  useEffect(() => {
    if (!enabled) return;
    const token = {};
    owners.push(token);
    const owns = () => owners[owners.length - 1] === token;
    const root = () => rootRef.current;
    /**
     * Esc / Ⓑ in a text field: stop typing and move the cursor to the next control (else the previous one). Focusing
     * the field itself again, as this used to, puts the caret straight back and the key does nothing.
     */
    const leaveTextField = (field: HTMLElement) => {
      field.blur();
      const r = root();
      if (!r) return;
      const list = focusables(r);
      const at = list.findIndex((x) => x === field || x.contains(field) || field.contains(x));
      const after = list.slice(at + 1).find((x) => !isTextEntry(x));
      const before = list.slice(0, Math.max(0, at)).reverse().find((x) => !isTextEntry(x));
      const next = after ?? before;
      if (next) focusEl(next);
    };

    const remember = (e: FocusEvent) => {
      const r = root();
      const t = e.target;
      if (!r || !(t instanceof HTMLElement) || !r.contains(t)) return;
      let z: Element | null = t.closest("[data-nav-zone]");
      while (z && r.contains(z)) {
        lastInZone.set(z, t);
        z = z.parentElement?.closest("[data-nav-zone]") ?? null;
      }
      lastInZone.set(r, t);
      // Moved by anything but a direction (a click, the screen itself): there is nothing to walk back
      if (!moving) trail.length = 0;
      note(t);
    };
    /** The moves made, for the opposite press to walk back */
    const trail: { from: HTMLElement; to: Element; dir: Dir }[] = [];
    let moving = false;
    /** The last focused control and where it was, for when it goes away */
    let lastEl: HTMLElement | null = null;
    let lastBox: DOMRect | null = null;
    let lostAt: number | null = null;
    const note = (el: HTMLElement) => {
      lastEl = el;
      lastBox = boxOf(el);
    };
    document.addEventListener("focusin", remember);

    /** Where the cursor comes back to: the control nearest the place of one that is gone, else the screen's entry */
    const recover = (r: Element): HTMLElement | null => {
      if (lastBox && lastEl && !canResume(lastEl)) {
        const items = focusables(r)
          .filter((el) => !isTextEntry(el))
          .map((el) => navItem(el, r));
        const near = nearestToBox(lastBox, items);
        if (near) return near.ref;
      }
      return entryOf(r);
    };

    const groupOf = (el: Element | null) => el?.closest("[data-nav-zone]") ?? null;

    /** One step; false when there is nowhere to go (the key or stick can scroll the screen instead) */
    const step = (r: HTMLElement, active: HTMLElement, dir: Dir, big: boolean, repeats: number): boolean => {
      const repeat = repeats > 0;
      const across = dir === "left" || dir === "right";
      // A held left / right that arrived at a value leaves it alone: only a new push changes it
      if (repeat && across && takesValue(active) && !sameControl(pushFrom, active)) return true;
      if (adjust(active, dir, big, repeats)) return true;
      /** The opposite of the last move goes back where it came from */
      const back = () => {
        const last = trail[trail.length - 1];
        if (!last || last.to !== active || dir !== OPPOSITE[last.dir]) return false;
        if (!canResume(last.from) || !r.contains(last.from) || (repeat && groupOf(last.from) !== groupOf(active))) return false;
        trail.pop();
        focusEl(last.from);
        return true;
      };
      const record = () => {
        const to = document.activeElement;
        if (to && to !== active && trail.push({ from: active, to, dir }) > TRAIL_MAX) trail.shift();
      };
      // A segmented row steps its own choice before anything walks back
      const segment = across && active.getAttribute("role") === "radio";
      if (!segment && back()) return true;
      for (let i = moveHandlers.length - 1; i >= 0; i--) {
        if (!moveHandlers[i](dir)) continue;
        const to = document.activeElement;
        if (to !== active) {
          // A held direction never leaves its group, whoever moves it
          if (repeat && to && groupOf(to) !== groupOf(active)) focusEl(active);
          else {
            if (to) reveal(to);
            record();
          }
        }
        return true;
      }
      if (segment && back()) return true;
      const items = focusables(r)
        .filter((el) => !scrolledAway(el, active))
        .map((el) => navItem(el, r));
      const target = pickTarget(navItem(active, r), items, dir)?.ref;
      if (!target || (repeat && groupOf(target) !== groupOf(active))) return false;
      focusEl(landingFor(target, active, r));
      record();
      return true;
    };

    const move = (dir: Dir, big = false, repeats = 0): boolean => {
      const r = root();
      if (!r) return false;
      const active = document.activeElement as HTMLElement | null;
      moving = true;
      try {
        if (!active || !r.contains(active) || active === r) {
          const el = recover(r);
          if (el) focusEl(el);
          return Boolean(el);
        }
        note(active);
        return step(r, active, dir, big, repeats);
      } finally {
        moving = false;
      }
    };

    const press = () => {
      const r = root();
      const active = document.activeElement as HTMLElement | null;
      if (!r || !active || !r.contains(active)) {
        move("down");
        return;
      }
      note(active);
      if (isTextEntry(active)) {
        active.select?.();
        return;
      }
      if (active instanceof HTMLSelectElement || (active instanceof HTMLInputElement && active.type === "range")) return;
      active.click();
    };

    const goBack = () => {
      if (!interceptBack()) ref.current.onBack?.();
    };

    /** A page turn for a paged list inside this screen; false when there is none */
    const turnPage = (step: 1 | -1): boolean => {
      const r = root();
      if (!r) return false;
      for (let i = pageHandlers.length - 1; i >= 0; i--) {
        const el = pageHandlers[i].el();
        if (el && r.contains(el) && pageHandlers[i].turn(step)) return true;
      }
      return false;
    };

    const onKey = (e: KeyboardEvent) => {
      if (isMenuNavSuspended() || e.defaultPrevented || !owns()) return;
      // Alt / Cmd + ← is the browser's Back, Ctrl + Q its own shortcut: none of them are menu keys (Shift is: big steps)
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const o = ref.current;
      const back = o.onBack || backHandlers.length ? goBack : undefined;
      const target = e.target as Element | null;
      const typing = isTextEntry(target) || target instanceof HTMLSelectElement;
      const call = (fn?: () => void) => {
        if (!fn) return;
        e.preventDefault();
        fn();
      };
      switch (e.code) {
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight": {
          // A text area's arrows move its caret, all four; Esc / Tab leave it
          if (target instanceof HTMLTextAreaElement) return;
          if (isTextEntry(target) && (e.code === "ArrowLeft" || e.code === "ArrowRight")) return;
          // A drop-down's open list takes the arrows; closed, up / down move on and left / right step its options
          if (target instanceof HTMLSelectElement && listOpen(target)) return;
          const dir = e.code.slice(5).toLowerCase() as Dir;
          restPointer();
          // Nothing that way: the key scrolls the screen as it would anywhere else (not on a control whose own arrow
          // keys would change its value instead)
          if (move(dir, e.shiftKey, Number(e.repeat)) || ownsArrows(target)) e.preventDefault();
          return;
        }
        case "Enter":
        case "NumpadEnter":
          // Buttons press themselves; checkboxes and the rest need a nudge
          if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement || typing) return;
          return call(press);
        case "Escape":
          if (o.keyboardBack === false) return;
          if (isTextEntry(target)) {
            leaveTextField(target as HTMLElement);
            e.preventDefault();
            return;
          }
          return call(back);
        case "Backspace":
          if (typing) return;
          return call(back);
        case "Delete":
          if (!o.rowReset || typing || e.repeat) return;
          if (resetRow()) e.preventDefault();
          return;
        case "KeyQ":
          if (typing || e.repeat) return;
          return call(o.onPrevTab);
        case "KeyE":
          if (typing || e.repeat) return;
          return call(o.onNextTab);
        case "KeyY":
          if (typing || e.repeat) return;
          return call(o.onAlt);
        case "KeyZ":
        case "KeyC":
        case "PageUp":
        case "PageDown":
          if (typing || e.repeat) return;
          if (turnPage(e.code === "KeyZ" || e.code === "PageUp" ? -1 : 1)) e.preventDefault();
          return;
      }
    };
    window.addEventListener("keydown", onKey);

    // Controller & wheels: standard-mapping gamepads plus non-standard wheels with a POV hat switch (e.g. Logitech
    // G920 / G29 on Chrome macOS & Windows, any wheel's two hat axes on Linux). Button edges only (a button held from the previous screen does not fire),
    // directions auto-repeat while held. Non-standard wheels never read analog axes so resting pedals cannot scroll.
    let raf = 0;
    const prevByPad = new Map<string, boolean[]>();
    const repeatByPad = new Map<string, { at: number; count: number }[]>();
    const poll = (t: number) => {
      raf = requestAnimationFrame(poll);
      const pads = connectedPads();
      const seen = new Set<string>();
      const o = ref.current;
      // The focused control went away (a list filtered, a panel changed): under a pad or the keys the cursor comes back
      const r = root();
      const nowhere = !document.activeElement || document.activeElement === document.body;
      if (r && nowhere && lastEl && !canResume(lastEl) && currentInputMode() !== "pointer" && !isMenuNavSuspended() && owns()) {
        lostAt ??= t;
        if (t - lostAt >= LOST_MS) {
          lostAt = null;
          const el = recover(r);
          if (el) focusEl(el);
          // Nowhere to go back to: not looked for again every frame
          else lastEl = null;
        }
      } else lostAt = null;
      for (const pad of pads) {
        const key = padKey(pad);
        const now = padState(pad, key, t);
        if (!now) continue;
        seen.add(key);
        const prev = prevByPad.get(key);
        // First frame for this device, or not the screen on top: keep the baseline current so held inputs do not fire
        if (!prev || isMenuNavSuspended() || !owns()) {
          prevByPad.set(key, now);
          repeatByPad.delete(key);
          continue;
        }
        if (now.some((d, i) => d && !prev[i])) {
          notePadInput(pad.id);
          restPointer();
        }
        const big = now[11] || now[12];
        const handlers: ((repeats?: number) => void)[] = [
          ...DIRS.map((d) => (repeats = 0) => {
            if (!repeats) pushFrom = document.activeElement;
            // Past the last control up or down, the stick/D-pad scrolls on to the text below (or above) it
            if (!move(d, big, repeats) && (d === "up" || d === "down")) scrollPast(document.activeElement ?? root(), d);
          }),
          press,
          () => {
            // Ⓑ in a text field just leaves the field
            const a = document.activeElement;
            if (isTextEntry(a)) {
              leaveTextField(a as HTMLElement);
              return;
            }
            // B has no event of its own for the interface sound: said here when it stepped back (docs/DESIGN.md §12), the
            // cursor gone elsewhere or its screen gone, as for Esc; a B that changed nothing (a dialog that answers only
            // to its buttons) is silent. Looked at once the screen has drawn the step
            const before = document.activeElement;
            goBack();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const now = document.activeElement;
                if (now !== before || (before && (!before.isConnected || before.closest("[inert]")))) queueUiSound("back");
              }),
            );
          },
          () => o.onStart?.(),
          () => o.onPrevTab?.(),
          () => o.onNextTab?.(),
          () => void (o.rowReset && resetRow()),
          () => o.onAlt?.(),
          () => void turnPage(-1),
          () => void turnPage(1),
        ];
        let repeatAt = repeatByPad.get(key);
        if (!repeatAt) {
          repeatAt = [];
          repeatByPad.set(key, repeatAt);
        }
        now.forEach((isDown, i) => {
          const held = repeatAt![i];
          if (isDown && !prev[i]) {
            handlers[i]();
            repeatAt![i] = { at: t + REPEAT_DELAY_MS, count: 0 };
          } else if (isDown && i < 4 && held && t >= held.at) {
            handlers[i](++held.count);
            held.at = t + REPEAT_RATE_MS;
          }
        });
        prevByPad.set(key, now);
      }
      for (const k of prevByPad.keys()) {
        if (!seen.has(k)) {
          prevByPad.delete(k);
          repeatByPad.delete(k);
        }
      }
    };
    raf = requestAnimationFrame(poll);

    // Start on the screen's default control so a controller has a visible focus at once
    if (ref.current.autoFocus !== false) {
      requestAnimationFrame(() => {
        const r = root();
        if (!r || (document.activeElement && r.contains(document.activeElement))) return;
        const el = entryOf(r);
        if (el) (el.focus as (o?: object) => void)({ preventScroll: true });
      });
    }

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", remember);
      const i = owners.lastIndexOf(token);
      if (i >= 0) owners.splice(i, 1);
    };
  }, [enabled, rootRef]);
}
