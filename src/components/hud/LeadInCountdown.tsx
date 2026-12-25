"use client";

import React, { useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { leadInShown } from "@/lib/sim/lead-in";

const none = () => null;

/**
 * A flying lap's lead-in (sim/lead-in.ts): 3, 2, 1 while the car comes up to its start and the wheel stays limp, then GO
 * as it becomes the driver's. Under the top-centre gantry, in the rolling start's caution colour, the GO in the gain
 * colour. Drawn from the count's own store, so it renders only as the count changes
 */
export function LeadInCountdown({ compact = false }: { compact?: boolean }) {
  const tx = useTranslations("hud.leadIn");
  const count = useSyncExternalStore(leadInShown.subscribe, leadInShown.get, none);
  if (count === null) return null;
  const go = count === 0;
  const pipsLit = go ? 3 : 3 - count;
  return (
    <div
      role="status"
      aria-live="assertive"
      aria-label={go ? tx("goLabel") : tx("countLabel", { count })}
      className={`pointer-events-none flex flex-col items-center ${compact ? "gap-0.5" : "gap-1"}`}
    >
      <div className="flex items-center gap-3 border-t-2 border-lc-caution bg-lc-void/86 px-5 py-1.5 shadow-lc-pop sm:px-6 sm:py-2 short:gap-2 short:px-4 short:py-1">
        <div className="flex gap-1.5" aria-hidden="true">
          {[0, 1, 2].map((i) => {
            const lit = i < pipsLit;
            const colour = go ? "var(--color-lc-gain)" : "var(--color-lc-caution)";
            return (
              <span
                key={i}
                className={`block size-3 rounded-full sm:size-3.5 short:size-2.5 ${lit ? "" : "inset-ring inset-ring-lc-caution/35"}`}
                style={{
                  backgroundColor: lit ? colour : "color-mix(in srgb, var(--color-lc-caution) 16%, var(--color-lc-void))",
                  boxShadow: lit ? `0 0 12px ${colour}` : "inset 0 1px 3px var(--color-lc-void)",
                }}
              />
            );
          })}
        </div>
        <span
          key={count}
          aria-hidden="true"
          className={`lc-data text-[28px] leading-none font-bold uppercase sm:text-[36px] short:text-[22px] ${go ? "text-lc-gain" : "text-lc-caution"}`}
        >
          {go ? tx("go") : count}
        </span>
      </div>
      {!go && !compact ? (
        <span aria-hidden="true" className="hud-text-shadow text-[13px] font-semibold text-lc-chalk sm:text-[15px] short:text-[11px]">
          {tx("hint")}
        </span>
      ) : null}
    </div>
  );
}
