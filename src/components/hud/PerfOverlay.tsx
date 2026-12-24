"use client";

/**
 * The performance overlay (Settings > Display > Graphics, off by default, #21): Basic's one line of frame rate and
 * frame time; Medium's averages, frame time graph and picture; Advanced's where the time goes. Cut like the lap timing
 * box: a square plate, a label on the left and its value on the right in every row. React draws the labels once; the
 * values are written beside them by lib/perf-overlay/view.ts. Where it sits and how large it is come from the HUD
 * layout editor (F1TelemetryHud.tsx wraps it in the `performance` part).
 */
import React, { memo, useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { PerfOverlayLevel } from "@/lib/perf-overlay/levels";
import { startPerfView, type PerfRowId } from "@/lib/perf-overlay/view";

/** No row ever wraps: a label too long for its column gets shorter words in its language */
const LABEL = "text-[10px] leading-none font-bold tracking-[0.1em] whitespace-nowrap text-lc-slate uppercase rtl:tracking-normal phone:text-[9px] phone:tracking-[0.04em]";
const VALUE = "text-[12px] leading-none font-semibold whitespace-nowrap phone:text-[10px]";
const ROW = "flex items-baseline justify-between gap-2";
/** The big rows in two columns (Advanced on a phone: three, to end above the pads) */
const PAIR = "grid grid-cols-2 gap-x-6 gap-y-2 border-t border-white/7 px-4 py-2 phone:gap-x-4 phone:gap-y-0.5 phone:px-3 phone:py-1";

const PerfOverlayImpl: React.FC<{ level: Exclude<PerfOverlayLevel, "off"> }> = ({ level }) => {
  const tx = useTranslations("hud.perf");
  const values = useTranslations("hud.perf.values");
  const quality = useTranslations("settings.rows.quality.options");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => startPerfView(root.current!, level, values, quality), [level, values, quality]);
  const basic = level === "basic";
  const advanced = level === "advanced";

  const row = (id: PerfRowId, inset = false) => (
    <div data-perf-row className={`${ROW} ${inset ? "ps-3" : ""}`}>
      <span className={LABEL}>{tx(`rows.${id as "avg"}`)}</span>
      <span data-perf={id} dir="auto" className={VALUE} />
    </div>
  );
  const group = (children: React.ReactNode) => (
    // (on a phone a group may run on into the next column: the panel has to end above the pads)
    <div data-perf-group className="flex break-inside-avoid flex-col gap-1.5 pb-2.5 phone:break-inside-auto phone:gap-0.5 phone:pb-1">
      {children}
    </div>
  );

  // No backdrop blur: the graphics card would pay for it every frame, the thing the overlay measures
  return (
    <div
      ref={root}
      role="group"
      aria-label={tx("label")}
      data-perf-overlay={level}
      className={`lc-mono pointer-events-none bg-lc-void/90 text-lc-chalk tabular-nums ${
        basic ? "" : advanced ? "w-[392px] phone:w-[500px]" : "w-[392px] phone:w-56"
      }`}
    >
      {/* The big number, the frame's time beside it. Fixed room for both: nothing moves from 99 to 100 */}
      <div className={`flex items-baseline ${basic ? "gap-2 px-2.5 py-1.5" : "gap-3 px-4 pt-2.5 pb-2 phone:px-3 phone:py-1"}`}>
        <span data-perf="fps" dir="auto" className={`min-w-[7ch] leading-none font-semibold whitespace-nowrap ${basic ? "text-[13px]" : "text-[30px] phone:text-[18px]"}`}>
          {tx("waiting")}
        </span>
        <span data-perf="frameMs" dir="auto" className={`min-w-[7ch] leading-none font-semibold whitespace-nowrap text-lc-chalk/70 ${basic ? "text-[11px]" : "text-[13px] phone:text-[11px]"}`} />
      </div>
      {basic ? null : (
        <>
          <div data-perf-group className={`${PAIR} ${advanced ? "phone:grid-cols-3" : "phone:grid-cols-1"}`}>
            {row("avg")}
            {row("low")}
            {row("worst")}
          </div>
          {/* The graph reads left to right, oldest first, in every language */}
          <div className="border-t border-white/7 px-4 py-2 phone:px-3 phone:py-1">
            <canvas dir="ltr" aria-hidden className={`lc-mono block h-24 w-full ${advanced ? "phone:h-6" : "phone:h-10"}`} />
          </div>
          <div data-perf-group className={`${PAIR} ${advanced ? "phone:grid-cols-3" : "phone:grid-cols-1"}`}>
            {row("quality")}
            {row("picture")}
            {row("renderer")}
          </div>
          {advanced ? (
            <div className="columns-2 gap-6 border-t border-white/7 px-4 pt-2.5 phone:columns-3 phone:gap-4 phone:px-3 phone:pt-1">
              {group(
                <>
                  {row("script")}
                  {row("scene", true)}
                  {row("hud", true)}
                  {row("other", true)}
                </>
              )}
              {group(row("card"))}
              {group(
                <>
                  {row("step")}
                  {row("load")}
                  {row("delay")}
                </>
              )}
              {group(
                <>
                  {row("draws")}
                  {row("triangles")}
                  {row("textures")}
                  {row("meshes")}
                  {row("memory")}
                </>
              )}
              {group(
                <>
                  {row("screen")}
                  {row("limit")}
                  {row("auto")}
                </>
              )}
              {group(
                <>
                  {row("ping")}
                  {row("loss")}
                </>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};

export const PerfOverlay = memo(PerfOverlayImpl);
