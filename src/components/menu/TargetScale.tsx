"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { formatLapTime } from "@/components/hud/hud-format";
import { cx } from "@/components/ui/styles";
import { targetMs, TRIAL_TARGETS, type LapSpread, type TrialTarget } from "@/lib/net/trial-targets";

/** The scale runs from this far off the fastest lap, on the left, to the fastest lap */
const RANGE = 0.12;
const at = (over: number) => (1 - Math.min(Math.max(over, 0), RANGE) / RANGE) * 100;

const FILL: Record<TrialTarget, string> = { gold: "bg-lc-podium-gold", silver: "bg-lc-podium-silver", bronze: "bg-lc-podium-bronze" };
/** From left to right: each target with the share of the scale it starts and ends at */
const SPANS = [...TRIAL_TARGETS].reverse().map((t, i, all) => ({ id: t.id, from: at(t.over), to: at(all[i + 1]?.over ?? 0) }));

/**
 * A trial's Bronze, Silver and Gold times on a scale of how far off the week's fastest lap they are, how many drivers
 * are where on it, and the player's own lap. It reads left to right in every language, as a chart
 */
export const TargetScale: React.FC<{
  fastestMs: number;
  /** How the board's laps are spread; null when that isn't known (then the scale alone) */
  spread: LapSpread | null;
  /** The player's lap; null without one */
  lapMs: number | null;
  className?: string;
}> = ({ fastestMs, spread, lapMs, className }) => {
  const tx = useTranslations("menu.challenge");
  // (the last bar also takes everyone slower: none is drawn for them)
  const bars = spread ? spread.bars.slice(0, Math.round(RANGE / spread.step)).reverse() : [];
  const most = Math.max(1, ...bars);
  const mine = lapMs === null ? null : at(lapMs / fastestMs - 1);
  const times = Object.fromEntries(TRIAL_TARGETS.map((t) => [t.id, formatLapTime(targetMs(t.id, fastestMs))])) as Record<TrialTarget, string>;
  return (
    <div
      dir="ltr"
      role="img"
      aria-label={lapMs === null ? tx("scale", times) : tx("scaleMine", { ...times, time: formatLapTime(lapMs) })}
      className={cx("relative min-w-0 pt-8", className)}
    >
      <div className="flex h-12 items-end gap-px">
        {bars.map((n, i) => (
          <span key={i} className="min-h-px flex-1 rounded-t-xs bg-lc-line" style={{ height: `${(n / most) * 100}%` }} />
        ))}
      </div>
      <div className="relative mt-0.5 h-2.5 overflow-hidden rounded-full bg-lc-titanium">
        {SPANS.map((s) => (
          <span key={s.id} className={cx("absolute inset-y-0 border-l-2 border-lc-carbon", FILL[s.id])} style={{ left: `${s.from}%`, right: `${100 - s.to}%` }} />
        ))}
      </div>
      <div className="relative mt-1.5 h-9 text-lc-caption leading-tight">
        {SPANS.map((s) => {
          // Silver's stretch is the narrow one: its label ends where Gold's begins
          const end = s.id === "silver";
          return (
            <span
              key={s.id}
              className={cx("absolute top-0 flex flex-col whitespace-nowrap", end ? "items-end pe-2" : "items-start")}
              style={end ? { right: `${100 - s.to}%` } : { left: `${s.from}%` }}
            >
              <span className="text-lc-slate">{tx("target", { target: s.id })}</span>
              <span className="lc-mono font-bold text-lc-fog">{times[s.id]}</span>
            </span>
          );
        })}
      </div>
      {mine !== null && lapMs !== null ? (
        <>
          <span className="absolute top-6 h-[4.125rem] w-0.5 -translate-x-1/2 bg-lc-volt" style={{ left: `${mine}%` }} />
          <span
            className="lc-mono absolute top-0 -translate-x-1/2 rounded-lc-nub bg-lc-volt px-1.5 py-0.5 text-lc-caption leading-tight font-bold whitespace-nowrap text-lc-void"
            style={{ left: `clamp(2.25rem, ${mine}%, calc(100% - 2.25rem))` }}
          >
            {formatLapTime(lapMs)}
          </span>
        </>
      ) : null}
    </div>
  );
};
