"use client";

import React, { useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { carTitle, PlaceMark } from "@/components/career/career-ui";
import { formatLapTime } from "@/components/hud/hud-format";
import { AchievementTile, Card, EmptyState, Segmented, Stagger } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { HILL_BATCH_IDS } from "@/lib/hillclimb/batches";
import type { HillSave, TrophyFor } from "@/lib/hillclimb/hill-save";
import { hillVenues } from "@/lib/hillclimb/venue";
import { getTrackInfo } from "@/lib/track-registry";

const KINDS: readonly TrophyFor[] = ["festival", ...HILL_BATCH_IDS];

/** The trophy cabinet of a hill: the best of each kind, the player's record in each batch, and the weekends behind them */
export const HillTrophies: React.FC<{ save: HillSave; trackId: string }> = ({ save, trackId }) => {
  const tx = useTranslations("menu.hillClimb");
  const format = useFormatter();
  // The hills in this copy of the game, and any other the save knows
  const hills = [...new Set([...hillVenues().map((v) => v.id), ...save.past.map((p) => p.trackId)])];
  const [hill, setHill] = useState(() => (hills.includes(trackId) ? trackId : (hills[0] ?? trackId)));
  const trophies = save.trophies.filter((t) => t.trackId === hill);
  const records = save.records[hill] ?? {};
  const past = save.past.filter((p) => p.trackId === hill);

  return (
    <div className="flex min-w-0 flex-col gap-3 short:gap-2">
      {hills.length > 1 && hills.length <= 5 ? <Segmented size="sm" aria-label={tx("hill")} options={hills.map((id) => ({ id, label: getTrackInfo(id).name }))} value={hill} onChange={setHill} /> : null}
      <Card title={tx("cabinet")}>
        <Stagger className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {KINDS.map((kind) => {
            const won = trophies.filter((t) => t.kind === kind);
            const best = won.reduce<(typeof won)[number] | null>((b, t) => (!b || t.place < b.place ? t : b), null);
            return (
              <AchievementTile
                key={kind}
                icon={kind === "festival" ? "podium" : "medal"}
                title={kind === "festival" ? tx("driverOfFestival") : tx(`batch.${kind}`)}
                description={best ? undefined : tx(kind === "festival" ? "festivalLocked" : "batchLocked")}
                unlocked={best !== null}
                metal={best?.place}
                detail={best ? tx("wonCount", { count: won.length, date: format.dateTime(best.at, { day: "numeric", month: "short", year: "numeric" }) }) : undefined}
              />
            );
          })}
        </Stagger>
      </Card>

      <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2 short:gap-2">
        <Card title={tx("records")} description={tx("recordsDetail")}>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
            {HILL_BATCH_IDS.map((b) => {
              const r = records[b];
              return (
                <li key={b} className="flex min-h-11 items-center gap-3 rounded-lc-row bg-lc-well/80 px-3 py-1.5">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-lc-ui font-semibold text-lc-chalk">{tx(`batch.${b}`)}</span>
                    {r ? <span className="lc-hint truncate">{carTitle(r.car)}</span> : null}
                  </span>
                  <span className={r ? "lc-data text-lc-ui font-bold text-lc-best" : "lc-data text-lc-dim"}>{r ? <bdi>{formatLapTime(r.ms)}</bdi> : "–"}</span>
                </li>
              );
            })}
          </ul>
        </Card>
        <Card title={tx("pastWeekends")}>
          {past.length ? (
            <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0">
              {past.map((p) => (
                <li key={p.id} className="flex flex-col gap-2 rounded-lc-row bg-lc-well/80 px-3 py-2.5">
                  <span className="flex items-center justify-between gap-2">
                    <span className="lc-row-label">{tx(p.format === "festival" ? "formatFull" : "formatSingle")}</span>
                    <span className="lc-hint">{format.dateTime(p.at, { day: "numeric", month: "short", year: "numeric" })}</span>
                  </span>
                  {p.entries.map((e) => (
                    <span key={e.batch} className="flex items-center gap-2.5">
                      {e.final !== null ? <PlaceMark position={e.final} size="sm" /> : <Icon name="remove" size="sm" className="text-lc-dim" />}
                      <span className="min-w-0 flex-1 truncate text-lc-ui-sm text-lc-fog">
                        {tx(`batch.${e.batch}`)} · {carTitle(e.car)}
                      </span>
                      <span className="lc-data text-lc-ui-sm text-lc-chalk">{e.ms !== null ? <bdi>{formatLapTime(e.ms)}</bdi> : "–"}</span>
                    </span>
                  ))}
                  {p.tally || p.overall ? (
                    <span className="flex flex-wrap gap-1.5">
                      {p.tally ? (
                        <Badge tone={p.tally.place === 1 ? "best" : "neutral"} size="sm">
                          {tx("tallyPlace", { place: p.tally.place, count: p.tally.points })}
                        </Badge>
                      ) : null}
                      {p.overall ? (
                        <Badge tone="neutral" size="sm">
                          {tx("overallPlace", { place: p.overall })}
                        </Badge>
                      ) : null}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Icon name="podium" />}>{tx("noPast")}</EmptyState>
          )}
        </Card>
      </div>
    </div>
  );
};
