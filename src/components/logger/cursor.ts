"use client";

/**
 * The one cursor every view of the data logger follows: a distance along the lap. It lives outside React, so moving it
 * redraws canvases and read-outs, at most once a frame, without a render.
 */
import { useEffect, useRef } from "react";

export interface Cursor {
  get: () => number;
  set: (s: number) => void;
  /** Called (once per frame at most) after the cursor moved; returns the way to stop */
  subscribe: (listener: () => void) => () => void;
}

export function createCursor(max: number): Cursor {
  let s = 0;
  let raf = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => s,
    set: (next) => {
      const to = Math.max(0, Math.min(max, Number.isFinite(next) ? next : 0));
      if (to === s) return;
      s = to;
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          for (const l of listeners) l();
        });
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Runs `onMove` with the cursor after every move, and after every render (what it writes into may be new) */
export function useCursor(cursor: Cursor, onMove: (s: number) => void): void {
  const latest = useRef(onMove);
  latest.current = onMove;
  useEffect(() => {
    latest.current(cursor.get());
  });
  useEffect(() => cursor.subscribe(() => latest.current(cursor.get())), [cursor]);
}
