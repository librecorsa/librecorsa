"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { LapConditionBadges } from "@/components/board/LapConditionBadges";
import { formatLapTime } from "@/components/hud/hud-format";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/styles";
import type { Side } from "./draw";
import type { LoggerLap } from "./laps";

/** A lap's mark as the charts draw it: A a blue circle, B an amber diamond */
export const LapGlyph: React.FC<{ side: Side; className?: string }> = ({ side, className }) => (
  <svg aria-hidden viewBox="0 0 12 12" className={cx("size-3 shrink-0", side === "a" ? "fill-lc-azure" : "fill-lc-amber", className)}>
    {side === "a" ? <circle cx="6" cy="6" r="5" /> : <path d="M6 0 12 6 6 12 0 6Z" />}
  </svg>
);

/** The lap's line in the legend: A solid, B dashed */
export const LapLine: React.FC<{ side: Side }> = ({ side }) => (
  <svg aria-hidden viewBox="0 0 24 6" className={cx("h-1.5 w-6 shrink-0", side === "a" ? "stroke-lc-azure" : "stroke-lc-amber")}>
    <line x1="0" y1="3" x2="24" y2="3" strokeWidth="2.5" strokeDasharray={side === "b" ? "7 4" : undefined} />
  </svg>
);

export interface LapCardProps {
  side: Side;
  lap: LoggerLap | null;
  status: "loading" | "failed" | null;
  carName: string;
  onChoose: () => void;
  onRetry: () => void;
  compact?: boolean;
  /** One line, for a screen too short for cards (a phone held sideways) */
  row?: boolean;
}

export const LapCard: React.FC<LapCardProps> = ({ side, lap, status, carName, onChoose, onRetry, compact, row }) => {
  const tx = useTranslations("hud.dataLogger");
  const name = side === "a" ? tx("lapA") : tx("lapB");
  const source = !lap
    ? ""
    : lap.source === "session" && lap.lapNumber !== undefined
      ? tx("source.sessionLap", { lap: lap.lapNumber })
      : tx(`source.${lap.source}`);
  const c = lap?.rec.conditions;
  const frame = cx(
    "min-w-0 rounded-lc-card border border-white/7 bg-lc-carbon/80",
    side === "a" ? "border-s-2 border-s-lc-azure" : "border-s-2 border-s-lc-amber",
  );
  const change = (
    <Button size="xs" variant="secondary" aria-label={side === "a" ? tx("changeA") : tx("changeB")} onClick={onChoose}>
      {tx("change")}
    </Button>
  );
  if (row) {
    return (
      <section aria-label={name} className={cx(frame, "flex items-center gap-2 py-1 pe-1 ps-2.5")}>
        <LapGlyph side={side} />
        <span className="lc-label shrink-0 text-lc-fog">{name}</span>
        {status === "loading" ? (
          <span role="status" className="min-w-0 flex-1 truncate text-lc-caption text-lc-slate">
            {tx("loading")}
          </span>
        ) : status === "failed" ? (
          <span role="alert" className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate text-lc-caption text-lc-fog">{tx("loadFailed")}</span>
            <Button size="xs" variant="secondary" onClick={onRetry}>
              {tx("retry")}
            </Button>
          </span>
        ) : lap ? (
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="lc-data shrink-0 text-lc-ui text-lc-chalk" dir="ltr">
              {formatLapTime(lap.rec.lapTimeMs)}
            </span>
            <span className="truncate text-lc-caption text-lc-fog" title={carName}>
              {lap.driver ?? lap.rec.driverName}
            </span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-lc-caption text-lc-slate">{tx("noLap")}</span>
        )}
        {change}
      </section>
    );
  }
  return (
    <section aria-label={name} className={cx(frame, "flex flex-col gap-1 p-2.5")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 lc-label text-lc-fog">
          <LapGlyph side={side} />
          <span className="truncate">{name}</span>
        </span>
        {change}
      </div>
      {status === "loading" ? (
        <div role="status" className="flex flex-col gap-1.5 py-1">
          <Skeleton shape="line" className="h-5 w-24" />
          <Skeleton shape="line" className="h-3 w-32" />
          <span className="sr-only">{tx("loading")}</span>
        </div>
      ) : status === "failed" ? (
        <div role="alert" className="flex flex-col items-start gap-1.5">
          <span className="text-lc-caption text-lc-fog">{tx("loadFailed")}</span>
          <Button size="xs" variant="secondary" onClick={onRetry}>
            {tx("retry")}
          </Button>
        </div>
      ) : lap ? (
        <>
          <span className="lc-data text-lc-stat leading-none text-lc-chalk" dir="ltr">
            {formatLapTime(lap.rec.lapTimeMs)}
          </span>
          <span className="truncate text-lc-ui-sm font-semibold text-lc-chalk">{lap.driver ?? lap.rec.driverName}</span>
          <span className="truncate text-lc-caption text-lc-fog">{carName}</span>
          {compact ? null : (
            <span className="truncate text-lc-micro text-lc-slate">
              {source}
              {lap.rec.recordedAt > 0 ? ` · ${new Date(lap.rec.recordedAt).toLocaleDateString()}` : ""}
            </span>
          )}
          {c && !compact ? (
            <span className="flex flex-wrap gap-1">
              <LapConditionBadges assists={c.assists} realism={c.realism} surface={c.surface} />
            </span>
          ) : null}
        </>
      ) : (
        <span className="py-1 text-lc-caption text-lc-slate">{tx("noLap")}</span>
      )}
    </section>
  );
};
