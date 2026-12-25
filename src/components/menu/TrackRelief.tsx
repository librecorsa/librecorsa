"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { motionMode } from "@/components/ui/motion";
import { cx } from "@/components/ui/styles";
import { buildRelief, fitRelief, paintRelief, RELIEF_SWING, type ReliefFit, type ReliefTrack, type ReliefTurn } from "./track-relief";

/** How fast the drawing closes on a new value: the time it takes for about two thirds of the way (ms) */
const EASE_MS = 130;
/** Nearer than this it is there: a tenth of a pixel on the widest screen */
const CLOSE_ENOUGH = 0.0001;
/** Sharp on a Retina screen; a phone's 3x would hold more than twice the memory for no more to see */
const MAX_PIXEL_RATIO = 2;

/**
 * The circuit as a solid with its own heights (track-relief.ts), lit in volt as far as `value` and turning a little as it
 * goes. It fills its parent, eases to each new value and then stops: nothing is drawn between two values, so the load has
 * the main thread. While that is busy the drawing holds still (the bar under the number is what moves then). `done` or a
 * value lower than the last (a new load) shows at once. Asked for less motion, it neither eases nor turns.
 */
export const TrackRelief: React.FC<{
  track: ReliefTrack;
  turns: readonly ReliefTurn[];
  value: number;
  done: boolean;
  /** Its name for screen readers */
  label: string;
  className?: string;
}> = ({ track, turns, value, done, label, className }) => {
  const relief = useMemo(() => buildRelief(track, turns), [track, turns]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawn = useRef(value);
  const target = useRef({ value, done });
  const fitted = useRef<{ relief: typeof relief; w: number; h: number; still: boolean; fit: ReliefFit } | null>(null);
  const frame = useRef<number | null>(null);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g || !relief) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const still = motionMode() !== "full";
    let own = fitted.current;
    if (!own || own.relief !== relief || own.w !== w || own.h !== h || own.still !== still) {
      own = fitted.current = { relief, w, h, still, fit: fitRelief(relief, w, h, still ? 0 : RELIEF_SWING) };
    }
    // The interface's own zoom (.lc-ui-zoom) counts too: the box on the screen, in the screen's pixels
    const ratio = Math.min(MAX_PIXEL_RATIO, ((canvas.getBoundingClientRect().width || w) / w) * (window.devicePixelRatio || 1));
    const bw = Math.round(w * ratio);
    const bh = Math.round(h * ratio);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    g.setTransform(bw / w, 0, 0, bh / h, 0, 0);
    g.clearRect(0, 0, w, h);
    paintRelief(g, relief, own.fit, drawn.current, still ? 0 : drawn.current * 2 - 1, {
      font: getComputedStyle(canvas).fontFamily,
      head: !target.current.done,
    });
  }, [relief]);

  // A run of frames draws with the newest painter, whatever circuit it began on
  const painter = useRef(paint);

  // A new value: at once where it must not ease, else a frame at a time until the drawing is there
  useLayoutEffect(() => {
    target.current = { value, done };
    painter.current = paint;
    if (frame.current !== null) return;
    if (done || value < drawn.current || motionMode() !== "full") {
      drawn.current = value;
      paint();
      return;
    }
    let last = performance.now();
    const step = (now: number) => {
      const goal = target.current;
      const left = goal.value - drawn.current;
      const there = goal.done || left < CLOSE_ENOUGH;
      drawn.current = there ? goal.value : drawn.current + left * (1 - Math.exp(-Math.max(0, now - last) / EASE_MS));
      last = now;
      painter.current();
      frame.current = there ? null : requestAnimationFrame(step);
    };
    // Not drawn yet, or another circuit: it starts from what it shows now
    if (fitted.current?.relief !== relief || !relief) paint();
    if (value - drawn.current >= CLOSE_ENOUGH) frame.current = requestAnimationFrame(step);
  }, [value, done, paint, relief]);

  // The box changes (the window, the interface size), and the numbers' font may come after the first drawing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gone = false;
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => paint());
    watch?.observe(canvas);
    void document.fonts?.ready.then(() => {
      if (!gone) paint();
    });
    return () => {
      gone = true;
      watch?.disconnect();
    };
  }, [paint]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );

  return <canvas ref={canvasRef} role="img" aria-label={label} className={cx("lc-data absolute inset-0 size-full", className)} />;
};
