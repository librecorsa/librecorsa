"use client";

import React, { useEffect, useRef } from "react";
import type { StreetNetwork } from "@/lib/streets";
import { streetMarkers } from "@/lib/street-markers";
import { watchStreetMap } from "@/lib/street-map";
import { useHudMode } from "../hud-mode";
import { StreetMapPainter, type StreetMapLook } from "./street-map-painter";

/** The canvas's size on screen is looked at again every this many frames: the HUD's size is a transform, which nothing announces */
const MEASURE_EVERY = 45;
/** No sharper than this many pixels for a px of the look */
const MAX_RATIO = 4;

/**
 * The map of a free-roam map in a HUD layout: the streets round the car, drawn with the session's own frames
 * (street-map.ts) and never by a render. `look` is a constant of the layout.
 */
export const StreetMap: React.FC<{ net: StreetNetwork; look: StreetMapLook; label?: string; className?: string }> = React.memo(function StreetMap({
  net,
  look,
  label,
  className = "",
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const shown = useHudMode() !== "hidden";
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!shown || !canvas || !ctx) return;
    // The page's colours, resolved where the canvas stands: it cannot read a CSS variable itself. Each on an element of
    // its own, so none can come back as the one read before it (a style that is easing from one colour to the next)
    const resolved = (css: string): string => {
      const probe = document.createElement("i");
      probe.style.cssText = "display:none;transition:none";
      probe.style.color = css;
      canvas.after(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    const painter = new StreetMapPainter(ctx, net, look, resolved);
    let frames = 0;
    let width = 0;
    const measure = (): void => {
      const now = canvas.getBoundingClientRect().width * window.devicePixelRatio;
      if (Math.abs(now - width) < 0.5) return;
      width = now;
      const ratio = Math.min(width / look.w, MAX_RATIO);
      canvas.width = Math.round(look.w * ratio);
      canvas.height = Math.round(look.h * ratio);
      painter.resized(ratio);
    };
    return watchStreetMap((frame) => {
      if (frames++ % MEASURE_EVERY === 0) measure();
      // (0: its part of the HUD is hidden)
      if (width > 0) painter.paint(frame, streetMarkers(), performance.now());
    });
  }, [net, look, shown]);
  return <canvas ref={ref} data-street-map="" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={`block ${className}`} style={{ width: look.w, height: look.h }} />;
});
