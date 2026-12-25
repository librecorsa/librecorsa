"use client";

/**
 * The Telemetry layout (`sim-telemetry`): what the physics is doing, for watching it work. Everything is on one
 * full-viewport canvas (sim-telemetry-painter.ts) along the left and right edges, the centre of the view left clear;
 * only the MFD and what the shared layer hands over are React, at the bottom and top edges.
 *
 * Zero React while driving: the canvas is mounted once and one requestAnimationFrame loop reads the telemetry and
 * draws. Under V4 it reads the sim's HUD frame through the `SabHudRuntime` (sab-hud-source.ts); under the TS physics
 * the live telemetry store. Nothing here sets state after mount, and the shared layer renders this layout only when
 * something it lays out moves (F1TelemetryHud), not at the telemetry's rate.
 */
import React, { useEffect, useMemo, useRef } from "react";
import type { CarTelemetry } from "@/types/f1";
import { useTranslations } from "use-intl/react";
import { onFreeRoamMap } from "@/lib/free-roam";
import { anchor, revRangeOf, type HudDesignProps, type HudStyleOptions } from "./hud-style-parts";
import { CORNER_EDGE, EDGE, HARD } from "./BladeParts";
import { createSimTelemetryModel, updateSimTelemetryModel } from "../sim-telemetry-model";
import { SimTelemetryPainter, SIM_TELEMETRY_WORDS_EN, type SimTelemetryWords } from "../sim-telemetry-painter";
import { TelemetryCanvasSource } from "../sim-telemetry-source";
import type { SabHudRuntime } from "../sab-hud-source";
import { hudEnd, hudStart } from "@/lib/perf-overlay/hud-clock";

/** The shared layer's own trace, radar, delta bar, damage, splits and key hints all stay off: the canvas has them */
export const SIM_TELEMETRY_STYLE: HudStyleOptions = {
  bottomClearance: 0,
  ownTrace: true,
  ownsBottomLeft: true,
  mfdFolded: true,
  // A sprint's panel stays up for a minute on a free-roam map: under the rev lights, not over them
  topClearanceFor: () => (onFreeRoamMap() ? 32 : 0),
  ownDeltaBar: true,
  ownRadar: true,
  ownDamage: true,
  ownSplits: true,
};

const MAX_DPR = 2;

/** The plates' words in the player's language (English key by key where a language has none yet) */
function useSimTelemetryWords(): SimTelemetryWords {
  const tx = useTranslations("hudStyles.simTelemetry");
  return useMemo(() => {
    const out = { ...SIM_TELEMETRY_WORDS_EN };
    for (const key of Object.keys(out) as (keyof SimTelemetryWords)[]) {
      if (key !== "corners" && key !== "overtakeStates" && key !== "bodyZones") (out as Record<string, unknown>)[key] = tx(key);
    }
    out.bodyZones = [tx("bodyFront"), tx("bodyRear"), tx("bodyLeft"), tx("bodyRight")];
    out.overtakeStates = ["", tx("overtakeNotYet"), tx("overtakeReady"), tx("overtakeInUse")];
    return out;
  }, [tx]);
}

export const SimTelemetryHud: React.FC<HudDesignProps> = ({ t, mfd, channels, leftExtra, scale, liveTelemetry, sabHud, menuRoom = 0 }) => {
  const words = useSimTelemetryWords();
  // The newest rendered telemetry, for a page with no live store (read in the frame loop, never rendered from)
  const latest = useRef<CarTelemetry>(t);
  latest.current = t;
  const read = useRef<() => CarTelemetry>(() => latest.current);
  read.current = liveTelemetry ?? (() => latest.current);
  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      <TelemetryCanvas sab={sabHud ?? null} read={read} words={words} menuRoom={menuRoom} />
      {/* Top centre, under the rev lights: only what the shared layer hands over */}
      {leftExtra ? (
        <div className={`absolute left-1/2 flex -translate-x-1/2 flex-col items-center gap-2 ${HARD}`} style={{ top: "6%", ...anchor(scale, "top center") }}>
          {leftExtra}
        </div>
      ) : null}
      {/* Bottom centre edge: the MFD (folded to its status line until opened) and the engineering channels */}
      {mfd || channels ? (
        <div className={`absolute left-1/2 flex -translate-x-1/2 flex-col items-center gap-2 ${HARD}`} style={{ bottom: EDGE, marginBottom: CORNER_EDGE, ...anchor(scale, "bottom center") }}>
          {mfd}
          {channels}
        </div>
      ) : null}
    </div>
  );
};

/** The canvas and its frame loop: mounted once per source (a V4 runtime or the TS store) and language */
function TelemetryCanvas({ sab, read, words, menuRoom }: { sab: SabHudRuntime | null; read: React.RefObject<() => CarTelemetry>; words: SimTelemetryWords; menuRoom: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const model = createSimTelemetryModel();
    const tsSource = sab ? null : new TelemetryCanvasSource(() => read.current(), revRangeOf);
    let painter: SimTelemetryPainter | null = null;
    let lastTick = -1;
    let raf = 0;

    const paint = (force: boolean) => {
      if (!painter) return;
      if (sab) {
        sab.poll();
        if (!force && sab.raw.tickSeq === lastTick) return;
        lastTick = sab.raw.tickSeq;
        updateSimTelemetryModel(model, sab.getSnapshot(), sab.raw);
      } else {
        updateSimTelemetryModel(model, tsSource!.sample(), null);
      }
      painter.draw(model, force);
    };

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
      painter = new SimTelemetryPainter(ctx, sab ?? tsSource!, w, h, sab !== null, words, !onFreeRoamMap(), menuRoom);
      paint(true);
    };

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const startMs = hudStart();
      paint(false);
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
      painter = null;
    };
  }, [sab, read, words, menuRoom]);
  return <canvas ref={canvasRef} aria-hidden="true" data-sim-telemetry="" className="pointer-events-none fixed inset-0 h-full w-full" />;
}
