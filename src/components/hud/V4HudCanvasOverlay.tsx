"use client";

/**
 * The V4 HUD's canvas layer (hud-canvas-layer.ts: rev LEDs, pedal / steering traces, the 20-car radar, tyre strips,
 * g meter) over the screen, fed by the SabHudRuntime that reads the sim's shared buffer.
 *
 * Zero React while driving: one full-viewport canvas is mounted once, and one requestAnimationFrame loop polls the
 * runtime and draws. No state is set after mount, so nothing here re-renders at the telemetry's rate. Nothing at all
 * is mounted without a runtime (the TS sim) or while the HUD is hidden.
 *
 * The canvas is sized in device pixels (capped at 2x) and drawn in CSS pixels through the context's transform, so a
 * `layout` is given in CSS pixels; it follows window resizes.
 */
import { useEffect, useRef } from "react";
import { HudCanvasLayer, type HudCanvasLayout } from "./hud-canvas-layer";
import type { SabHudRuntime } from "./sab-hud-source";
import { hudEnd, hudStart } from "@/lib/perf-overlay/hud-clock";

export interface V4HudCanvasOverlayProps {
  runtime: SabHudRuntime | null | undefined;
  /** False: nothing is mounted (paused, HUD hidden); default true */
  visible?: boolean;
  /** The widgets' boxes in CSS pixels (default: hud-canvas-layer.ts' arrangement for the viewport) */
  layout?: HudCanvasLayout;
}

const MAX_DPR = 2;

export function V4HudCanvasOverlay({ runtime, visible = true, layout }: V4HudCanvasOverlayProps) {
  if (!runtime || !visible) return null;
  return <ActiveOverlay runtime={runtime} layout={layout} />;
}

function ActiveOverlay({ runtime, layout }: { runtime: SabHudRuntime; layout?: HudCanvasLayout }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let layer: HudCanvasLayer | null = null;
    let raf = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      layer = new HudCanvasLayer(ctx, runtime, w, h, layout);
      layer.draw(true);
    };

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const startMs = hudStart();
      runtime.poll();
      layer?.draw();
      hudEnd(startMs);
    };

    resize();
    window.addEventListener("resize", resize);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      layer = null;
    };
  }, [runtime, layout]);

  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none fixed inset-0 h-full w-full" />;
}
