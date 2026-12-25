"use client";

import type React from "react";

export const isTextEntry = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "color"].includes(el.type));

/**
 * Where the mouse last moved. A page or modal opening under the cursor, or scrolling under it, puts a new control under
 * a resting pointer and the browser sends it a pointerenter at the same spot: that is not the player pointing at it.
 * After a controller or the keys, the mouse is at rest where it lies until it really moves: a tremble of a few pixels
 * is not the player either.
 */
let lastMove: { x: number; y: number } | null = null;
/** Where the mouse lay at the last controller or key press; null once it has moved away since */
let rest: { x: number; y: number } | null = null;
let resting = false;
const WAKE_PX = 6;

/** Said by the menu navigation when a direction or button comes from a controller or the keys */
export function restPointer(): void {
  resting = true;
  rest = lastMove;
}

/** The mouse has moved far enough from where it lay to be in use again */
function wakes(x: number, y: number): boolean {
  if (!resting) return true;
  // Not seen before the pad was used: it counts from here
  rest ??= { x, y };
  if (Math.hypot(x - rest.x, y - rest.y) < WAKE_PX) return false;
  resting = false;
  return true;
}

if (typeof window !== "undefined") {
  const note = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    lastMove = { x: e.clientX, y: e.clientY };
    wakes(e.clientX, e.clientY);
  };
  // A press counts too: the click that opens a panel is where the pointer rests while the rail reflows under it
  for (const type of ["pointermove", "pointerdown"] as const) window.addEventListener(type, note, { capture: true, passive: true });
  window.addEventListener("pointerdown", () => void (resting = false), { capture: true, passive: true });
}

/** Focuses a control under the pointer (hover and focus are the same highlight in the menus) */
export function focusOnHover(e: React.PointerEvent<HTMLElement>): void {
  if (e.pointerType !== "mouse") return;
  if (lastMove && lastMove.x === e.clientX && lastMove.y === e.clientY) return;
  if (!wakes(e.clientX, e.clientY)) return;
  const active = document.activeElement;
  if (isTextEntry(active) || active instanceof HTMLSelectElement) return;
  if (active !== e.currentTarget) (e.currentTarget.focus as (o?: object) => void)({ preventScroll: true });
}
