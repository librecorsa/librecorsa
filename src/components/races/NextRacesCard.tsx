"use client";

import React, { useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { RACE_SERIES_IDS, type RaceSeriesId } from "@/lib/net/race-series";
import type { ScheduledRaceInfo } from "@/lib/net/race-results";
import type { SeriesBoard } from "@/lib/net/series-client";
import type { SeriesPair, SeriesStart } from "@/lib/net/races-answer";
import { Clipped } from "@/components/board/Clipped";
import { Button, Card, Modal, Skeleton } from "@/components/ui";
import { LOCAL_TIME_ZONE, minuteDate } from "./local-time";

type Row = SeriesPair & { series: RaceSeriesId };

interface Names {
  trackName: (trackId: string) => string;
  carTitle: (race: Pick<ScheduledRaceInfo, "vehicle" | "car">) => string;
}

/**
 * The races' cars and circuits that come next: Race A's next starts, each on its own, then Race B's and C's next change,
 * and the rest of what is known on a button
 */
export const NextRacesCard: React.FC<Names & { board: SeriesBoard | null }> = ({ board, trackName, carTitle }) => {
  const tx = useTranslations("hud.openRaces.next");
  const format = useFormatter();
  const soon = board?.a.soon ?? [];
  const [open, setOpen] = useState(false);
  const all: Row[] = board
    ? RACE_SERIES_IDS.flatMap((series) => board[series].then.map((p) => ({ ...p, series }))).sort((a, b) => a.fromMs - b.fromMs || (a.series < b.series ? -1 : 1))
    : [];
  // The next change: Race B's at the end of the day, Race C's too when that is a Sunday
  const nextMs = all[0]?.fromMs;
  const next = all.filter((r) => r.fromMs === nextMs);
  const withC = next.some((r) => r.series === "c");
  const cChanges = all.find((r) => r.series === "c")?.fromMs;
  const date = (ms: number) => format.dateTime(minuteDate(ms), { year: "numeric", month: "numeric", day: "numeric", timeZone: LOCAL_TIME_ZONE });
  const day = (ms: number) => format.dateTime(minuteDate(ms), { weekday: "long", timeZone: LOCAL_TIME_ZONE });
  const time = (ms: number) => format.dateTime(minuteDate(ms), { hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE });
  const days = [...new Set(all.map((r) => r.fromMs))];
  // The change is at 00:00 UTC: still today by the player's clock where that is ahead of it
  const tomorrow = nextMs === undefined || date(nextMs) === date(Date.now() + 86_400_000);
  return (
    <Card
      title={tx(tomorrow && soon.length === 0 ? "title" : "titleLater")}
      action={
        all.length > next.length ? (
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {tx("week")}
          </Button>
        ) : null
      }
      bodyClassName="flex-1 gap-2.5"
    >
      {!board ? (
        <div aria-hidden className="flex flex-col gap-3 py-1">
          <Skeleton shape="line" className="w-3/4" />
          <Skeleton shape="line" className="w-2/3" />
        </div>
      ) : (
        <>
          {soon.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="lc-row-label m-0">{tx("race", { series: "a" })}</h3>
              <StartList rows={soon} time={time} trackName={trackName} carTitle={carTitle} />
            </section>
          ) : null}
          <section className="flex flex-col gap-1.5">
            {soon.length > 0 && tomorrow ? <h3 className="lc-row-label m-0">{tx("title")}</h3> : null}
            <PairList rows={next} trackName={trackName} carTitle={carTitle} />
          </section>
        </>
      )}
      {nextMs !== undefined ? (
        <p className="lc-hint m-0 mt-auto">
          {withC || cChanges === undefined ? tx("noteAll", { time: time(nextMs) }) : tx("note", { time: time(nextMs), day: day(cChanges) })}
        </p>
      ) : null}
      <Modal open={open} onClose={() => setOpen(false)} title={tx("weekTitle")} size="md">
        {days.map((ms) => (
          <section key={ms} className="flex flex-col gap-2 border-b border-lc-line pb-4 last:border-b-0 last:pb-0">
            <h3 className="lc-row-label m-0">{format.dateTime(minuteDate(ms), { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE })}</h3>
            <PairList rows={all.filter((r) => r.fromMs === ms)} trackName={trackName} carTitle={carTitle} />
          </section>
        ))}
      </Modal>
    </Card>
  );
};

/** Race A's starts to come: when, where, in what, and the time of day where it isn't the usual one */
const StartList: React.FC<Names & { rows: readonly SeriesStart[]; time: (ms: number) => string }> = ({ rows, time, trackName, carTitle }) => {
  const rx = useTranslations("hud.raceRules");
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
      {rows.map((r) => (
        <li key={r.fromMs} className="flex items-baseline gap-3 text-lc-ui">
          <span className="lc-mono shrink-0 text-lc-fog">{time(r.fromMs)}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <Clipped text={trackName(r.trackId)} className="truncate" />
            <span className="flex min-w-0 items-baseline gap-2.5">
              <Clipped text={carTitle(r)} className="min-w-0 truncate text-lc-slate" />
              {r.timeOfDay ? <span className="shrink-0 text-lc-fog">{rx("timeOfDay", { time: r.timeOfDay })}</span> : null}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
};

const PairList: React.FC<Names & { rows: readonly Row[] }> = ({ rows, trackName, carTitle }) => {
  const tx = useTranslations("hud.openRaces.next");
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
      {rows.map((r) => (
        <li key={r.series} className="flex items-baseline gap-3 text-lc-ui">
          <span className="lc-title w-8 shrink-0 text-lc-row-lg text-lc-fog" aria-label={tx("race", { series: r.series })}>
            {r.series.toUpperCase()}
          </span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
            <Clipped text={trackName(r.trackId)} className="truncate" />
            <Clipped text={carTitle(r)} className="truncate text-lc-slate" />
          </span>
        </li>
      ))}
    </ul>
  );
};
