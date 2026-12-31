"use client";

import React, { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { CHAMPIONSHIP_RESULTS, type ChampionshipRow, type ChampionshipTable } from "@/lib/net/championship";
import { driverNameKey, formatCount } from "@/lib/net/board-client";
import { fetchDriverRecord, type DriverRecord } from "@/lib/net/race-results";
import { safetyGrade } from "@/lib/net/safety-rating";
import { fetchChampionship } from "@/lib/net/series-client";
import { Clipped } from "@/components/board/Clipped";
import { Button, Card, Modal, Skeleton } from "@/components/ui";
import { PositionBadge } from "@/components/ui/badges";
import { cx } from "@/components/ui/styles";
import { LOCAL_TIME_ZONE, minuteDate } from "./local-time";

/** The drivers the card names; the table lists as many as the server gives */
const TOP = 3;

/**
 * This week's championship over the three races: its top three and the player's own line, their safety rating and how
 * many of their races they finish; the whole table and its rules on a button
 */
export const ChampionshipCard: React.FC<{
  driverName: string;
  /** Changes when a race may have been scored */
  refreshKey: string;
}> = ({ driverName, refreshKey }) => {
  const tx = useTranslations("hud.openRaces.championship");
  const format = useFormatter();
  const [read, setRead] = useState<{ table: ChampionshipTable | null; record: DriverRecord | null } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([fetchChampionship(driverName).catch(() => null), fetchDriverRecord(driverName).catch(() => null)]).then(([table, record]) => {
      if (live) setRead({ table, record });
    });
    return () => {
      live = false;
    };
  }, [driverName, refreshKey]);
  const table = read?.table ?? null;
  const record = read?.record ?? null;
  const mine = driverNameKey(driverName);
  const isMine = (r: ChampionshipRow) => mine !== "" && driverNameKey(r.name) === mine;
  const top = table?.rows.slice(0, TOP) ?? [];
  const own = table?.me && !top.some(isMine) ? table.me : null;
  const share = record && record.finishes !== undefined && record.starts > 0 ? Math.round((record.finishes / record.starts) * 100) : null;
  return (
    <Card
      title={tx("title")}
      action={
        table && table.rows.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {tx("full")}
          </Button>
        ) : null
      }
      bodyClassName="flex-1 gap-2.5"
    >
      {read === null ? (
        <div aria-hidden className="flex flex-col gap-3 py-1">
          <Skeleton shape="line" className="w-3/4" />
          <Skeleton shape="line" className="w-2/3" />
          <Skeleton shape="line" className="w-3/5" />
        </div>
      ) : top.length === 0 ? (
        <p className="lc-hint m-0">{tx(table ? "empty" : "failed")}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
          {[...top, ...(own ? [own] : [])].map((r) => (
            <li key={`${r.rank}-${r.name}`} className={cx("flex items-baseline gap-3 text-lc-ui", isMine(r) ? "text-lc-volt" : "text-lc-chalk")}>
              <span className={cx("lc-mono w-8 shrink-0", !isMine(r) && "text-lc-slate")}>{formatCount(r.rank)}</span>
              <Clipped dir="auto" text={r.name} className="min-w-0 flex-1 truncate" />
              <span className="lc-mono shrink-0 font-bold" aria-label={tx("points", { points: r.points, count: formatCount(r.points) })}>
                {formatCount(r.points)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {record?.safety || share !== null ? (
        <p className="lc-hint m-0 mt-auto flex flex-wrap gap-x-4 gap-y-1">
          {record?.safety ? (
            <span>
              {tx.rich("safety", {
                grade: safetyGrade(record.safety.sr),
                rating: Math.round(record.safety.sr),
                b: (chunks) => <b className="lc-mono font-bold text-lc-fog">{chunks}</b>,
              })}
            </span>
          ) : null}
          {share !== null ? <span>{tx("finished", { percent: share })}</span> : null}
        </p>
      ) : null}
      <Modal open={open} onClose={() => setOpen(false)} title={tx("title")} size="md">
        <p className="lc-body m-0">{tx("rules", { results: CHAMPIONSHIP_RESULTS })}</p>
        {table ? (
          <table className="w-full border-collapse" aria-label={tx("table")}>
            <thead>
              <tr className="border-b border-lc-line">
                <th scope="col" className={cx(TH, "text-start")}>
                  {tx("position")}
                </th>
                <th scope="col" className={cx(TH, "w-full text-start")}>
                  {tx("driver")}
                </th>
                <th scope="col" className={cx(TH, "text-end phone:hidden")}>
                  {tx("races")}
                </th>
                <th scope="col" className={cx(TH, "text-end")}>
                  {tx("wins")}
                </th>
                <th scope="col" className={cx(TH, "text-end")}>
                  {tx("pointsHead")}
                </th>
              </tr>
            </thead>
            <tbody>
              {[...table.rows, ...(table.me && !table.rows.some(isMine) ? [table.me] : [])].map((r) => (
                <tr
                  key={`${r.rank}-${r.name}`}
                  aria-current={isMine(r) ? "true" : undefined}
                  className={cx("h-11 border-b border-white/5 last:border-b-0", isMine(r) && "bg-lc-volt/8")}
                >
                  <td className="px-2">
                    <PositionBadge position={r.rank} player={isMine(r)} size="sm" className="min-w-10" />
                  </td>
                  <td className="max-w-0 px-2">
                    <Clipped dir="auto" text={r.name} className="block truncate text-lc-ui font-semibold" />
                  </td>
                  <td className="lc-mono px-2 text-end text-lc-ui-sm text-lc-fog phone:hidden">{r.races}</td>
                  <td className="lc-mono px-2 text-end text-lc-ui-sm text-lc-fog">{r.wins}</td>
                  <td className="lc-mono px-2 text-end text-lc-ui font-bold">{formatCount(r.points)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {table ? (
          <p className="lc-hint m-0">
            {tx("resets", {
              date: format.dateTime(minuteDate(table.endsMs), { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE }),
            })}
          </p>
        ) : null}
      </Modal>
    </Card>
  );
};

const TH = "lc-lbl px-2 pb-2 font-semibold whitespace-nowrap";
