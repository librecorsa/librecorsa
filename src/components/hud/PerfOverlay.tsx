"use client";

/**
 * The performance overlay (Settings > Display > Graphics, off by default, #21): Basic's one line of frame rate and
 * frame time; Medium's averages, frame time graph and picture; Advanced's where the time goes. React draws the empty
 * rows once; the numbers are written into them by lib/perf-overlay/view.ts. Where it sits and how large it is come
 * from the HUD layout editor (F1TelemetryHud.tsx wraps it in the `performance` part).
 */
import React, { memo, useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { PerfOverlayLevel } from "@/lib/perf-overlay/levels";
import { PERF_LEVEL_ROWS, startPerfView } from "@/lib/perf-overlay/view";

const PerfOverlayImpl: React.FC<{ level: Exclude<PerfOverlayLevel, "off"> }> = ({ level }) => {
  const tx = useTranslations("hud.perf");
  const quality = useTranslations("settings.rows.quality.options");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => startPerfView(root.current!, level, tx, quality), [level, tx, quality]);
  const basic = level === "basic";
  // Advanced is wider on a phone: its rows have to end above the pads
  const size = level === "advanced" ? "w-44 sm:w-72 phone:w-80 phone:text-[10px]" : "w-44 sm:w-56";
  // No backdrop blur: the graphics card would pay for it every frame, the thing the overlay measures
  return (
    <div
      ref={root}
      role="group"
      aria-label={tx("label")}
      data-perf-overlay={level}
      className={`lc-data pointer-events-none flex flex-col gap-0.5 border border-white/10 bg-lc-void/84 text-lc-chalk leading-tight tabular-nums ${
        basic
          ? "rounded-lc-nub px-1.5 py-0.5 text-[11px]"
          : `${size} rounded-lc-row px-2 py-1.5 text-[10px] sm:text-[11px]`
      }`}
    >
      {PERF_LEVEL_ROWS[level].map((id) => (
        <React.Fragment key={id}>
          <div
            data-perf={id}
            dir="auto"
            hidden={id !== "head"}
            // (a row of numbers alone lines up with the Arabic ones)
            className={`rtl:text-right ${id === "head" && !basic ? "text-[13px] font-semibold phone:text-[11px]" : ""}`}
          >
            {id === "head" ? tx("waiting") : null}
          </div>
          {/* The graph reads left to right, oldest first, in every language */}
          {id === "stats" ? <canvas dir="ltr" aria-hidden className={`my-0.5 h-9 w-full sm:h-12 ${level === "advanced" ? "phone:h-6" : ""}`} /> : null}
        </React.Fragment>
      ))}
    </div>
  );
};

export const PerfOverlay = memo(PerfOverlayImpl);
