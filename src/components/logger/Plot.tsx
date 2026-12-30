"use client";

/**
 * Two canvases one over the other: the drawing below, redrawn when the component renders or changes size, and the cursor
 * above, redrawn when the cursor moves. Sharp on any screen: the backing store follows the box's size in device pixels
 * (CSS zoom included), and the drawing is in the box's own CSS pixels.
 */
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { useCursor, type Cursor } from "./cursor";
import type { Ctx } from "./draw";

export interface PlotProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  cursor: Cursor;
  draw?: (c: Ctx) => void;
  drawCursor?: (c: Ctx, s: number) => void;
}

export const Plot = React.forwardRef<HTMLDivElement, PlotProps>(function Plot({ cursor, draw, drawCursor, className = "", ...rest }, ref) {
  const box = useRef<HTMLDivElement | null>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ draw, drawCursor });
  latest.current = { draw, drawCursor };

  const paint = (canvas: HTMLCanvasElement | null, fn: ((c: Ctx) => void) | undefined) => {
    const el = box.current;
    if (!canvas || !el || !fn) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w < 2 || h < 2) return;
    const rect = el.getBoundingClientRect();
    const ratio = (rect.width / w || 1) * Math.min(3, window.devicePixelRatio || 1);
    const bw = Math.round(w * ratio);
    const bh = Math.round(h * ratio);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    fn({ g, w, h, font: getComputedStyle(el).fontFamily });
  };
  const paintBase = () => paint(base.current, latest.current.draw);
  const paintTop = () => paint(top.current, latest.current.drawCursor && ((c) => latest.current.drawCursor!(c, cursor.get())));

  useLayoutEffect(paintBase);
  useCursor(cursor, paintTop);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      paintBase();
      paintTop();
    });
    watch.observe(el);
    // The mono face may arrive after the first paint
    void document.fonts?.ready.then(() => {
      paintBase();
      paintTop();
    });
    return () => watch.disconnect();
    // The painters read the latest drawings through refs
  }, []);

  return (
    <div
      ref={(el) => {
        box.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      // The charts and maps read left to right in every language, as their axes do
      dir="ltr"
      className={`lc-mono relative min-h-0 min-w-0 overflow-hidden ${className}`}
      {...rest}
    >
      {draw ? <canvas ref={base} aria-hidden className="absolute inset-0 size-full" /> : null}
      {drawCursor ? <canvas ref={top} aria-hidden className="pointer-events-none absolute inset-0 size-full" /> : null}
    </div>
  );
});
