"use client";

import { HudReading, useHudCue } from "./hot-hud";
import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { cx } from "@/components/ui/styles";
import { HUD_GLASS, HUD_LBL } from "./hud-format";

interface FfbMeterProps {
  /** Current rim force, -1..1 (+ = right) */
  force: number;
  clipping: boolean;
  /** Recent peak |force|, 0..>1 */
  peak: number;
  /** Suggested FFB gain; shows a button when it is a number */
  suggestedGain?: number | null;
  /** Absent for a static preview. Read alongside the HUD telemetry. */
  readMeter?: () => Pick<FfbMeterProps, "force" | "peak" | "clipping" | "suggestedGain">;
  onApplySuggestedGain?: () => void;
}

const clampForce = (v: number) => Math.max(-1, Math.min(1, v));

/**
 * Compact centred force feedback meter: live force, peak hold ticks, a clipping badge and, when the force clips or
 * stays light, a strength for this car (it shows in Settings > Force feedback, where it can be cleared).
 */
function forceText(force: number) {
  return `${force >= 0 ? "+" : "-"}${Math.round(Math.abs(force) * 100)}%`;
}

export const FfbMeter: React.FC<FfbMeterProps> = (props) => {
  const { readMeter, onApplySuggestedGain } = props;
  const meter = () => readMeter?.() ?? props;
  const gain = () => {
    const value = meter().suggestedGain;
    return value == null ? null : Math.round(value * 100);
  };
  // Only the clipping badge and the suggested-gain button change structure.
  const { clipping, gainValue } = useHudCue(null, () => ({ clipping: meter().clipping, gainValue: gain() }),
    () => null, (a, b) => a.clipping === b.clipping && a.gainValue === b.gainValue);
  const force = () => clampForce(meter().force);
  const peakPct = () => Math.min(1, Math.abs(meter().peak)) * 50;
  const fill = clipping ? "bg-lc-loss" : "bg-lc-info";
  const tx = useTranslations("hud.ffbMeter");
  const L = useMemo(() => ({ title: tx("title"), clipping: tx("clipping"), inRange: tx("inRange") }), [tx]);
  // Keep the percent sign and spacing exactly where each translation puts them.
  const peakText = tx.rich("peak", {
    value: "{value}",
    v: (chunks) => {
      const [before, after] = String(chunks).split("{value}");
      return <span className="lc-mono text-[11px] tracking-normal text-lc-fog">
        {before}<HudReading fields={[{ to: "text", read: () => Math.round(Math.abs(meter().peak) * 100) }]} />{after}
      </span>;
    },
  });
  const setCarText = useMemo(() => (gainValue === null ? "" : tx("setCar", { value: gainValue })), [tx, gainValue]);

  return (
    <section aria-label={L.title} className={`w-64 rounded-lc-tile px-3.5 py-3 ${HUD_GLASS}`}>
      <div className="mb-2 flex items-center justify-between">
        <span className={HUD_LBL}>{L.title}</span>
        <Badge size="hud" tone={clipping ? "bad" : "neutral"} variant={clipping ? "solid" : "outline"}>
          {clipping ? L.clipping : L.inRange}
        </Badge>
      </div>

      {/* Centred force bar: scaled from the centre, so it only animates transform */}
      <div className="relative h-2.5 overflow-hidden rounded-full bg-lc-titanium">
        <HudReading
          className={cx("absolute inset-y-0 left-1/2 w-1/2 origin-left", fill)}
          fields={[{ to: "style:transform", read: () => `scaleX(${Math.max(0, force())})` }]}
        />
        <HudReading
          className={cx("absolute inset-y-0 right-1/2 w-1/2 origin-right", fill)}
          fields={[{ to: "style:transform", read: () => `scaleX(${Math.max(0, -force())})` }]}
        />
        <HudReading className="absolute inset-0" fields={[{ to: "style:transform", read: () => `translateX(${-peakPct()}%)` }]}>
          <span className="absolute inset-y-0 left-1/2 w-px bg-white/80" />
        </HudReading>
        <HudReading className="absolute inset-0" fields={[{ to: "style:transform", read: () => `translateX(${peakPct()}%)` }]}>
          <span className="absolute inset-y-0 left-1/2 w-px bg-white/80" />
        </HudReading>
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-lc-chalk/50" />
      </div>

      <div className="mt-2 flex items-baseline justify-between">
        <HudReading fields={[{ to: "text", read: () => forceText(force()) }]} className={cx("lc-data text-[18px] leading-none", clipping ? "text-lc-loss" : "text-lc-chalk")} />
        <span className={HUD_LBL}>
          {peakText}
        </span>
      </div>

      {gainValue !== null ? (
        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="secondary" onClick={onApplySuggestedGain} disabled={!onApplySuggestedGain}>
            {setCarText}
          </Button>
        </div>
      ) : null}
    </section>
  );
};
