"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { carTitle, SeriesCarThumb } from "@/components/career/career-ui";
import { formatLapTime } from "@/components/hud/hud-format";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { Button, Card, cx, EmptyState } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { CHOSEN_TILE, CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import type { HillSessionId } from "@/lib/hillclimb/forecast";
import { runMs } from "@/lib/hillclimb/pace";
import { bestOf, nextSession, PLAYER_ID, QUALI_RUNS, qualifying, qualifyingOver, SHOOTOUT_ENTRIES, type HillWeekend } from "@/lib/hillclimb/weekend";
import { chanceIcon, NoTime, TimingTable, timingRows, useRoadWords, WEATHER_ICON, type HillWho } from "./hill-ui";
import { MulliganButton, NextRun } from "./NextRun";
import type { HillClimbWeekend } from "./useHillClimbWeekend";

const DAYS = [
  { day: "friday", sessions: ["practice"] },
  { day: "saturday", sessions: ["quali1", "quali2"] },
  { day: "sunday", sessions: ["final"] },
] as const satisfies readonly { day: string; sessions: readonly HillSessionId[] }[];

/** The three days with their weather: as forecast for the ones to come, as it is on the day */
export const DayStrip: React.FC<{ weekend: HillWeekend }> = ({ weekend }) => {
  const tx = useTranslations("menu.hillClimb");
  const words = useRoadWords();
  const today = weekend.day === "done" ? DAYS.length : DAYS.findIndex((d) => d.day === weekend.day);
  return (
    <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0" aria-label={tx("days")}>
      {DAYS.map((d, i) => (
        <li
          key={d.day}
          aria-current={i === today ? "step" : undefined}
          className={cx("flex min-w-0 flex-col gap-1.5 rounded-lc-tile border p-3 short:flex-row short:items-center short:gap-2.5 short:px-2.5 short:py-1.5", i === today ? "border-lc-chalk/70 bg-lc-carbon/90" : "border-lc-line bg-lc-carbon/60")}
        >
          <span className="flex items-center justify-between gap-2">
            <span className={cx("lc-title truncate text-lc-ui max-sm:text-lc-ui-sm", i < today ? "text-lc-slate" : "text-lc-chalk")}>{tx(`day.${d.day}`)}</span>
            {i < today ? <Icon name="success" size="sm" className="shrink-0 text-lc-gain max-sm:hidden" label={tx("dayOver")} /> : null}
          </span>
          <span className="lc-hint truncate max-sm:hidden short:hidden">{tx(`dayDetail.${d.day}`)}</span>
          {d.sessions.map((s) => {
            const sky = weekend.forecast[s];
            const known = i <= today;
            return (
              <span key={s} className="flex min-w-0 items-center gap-1.5 text-lc-caption text-lc-fog">
                <Icon name={known ? WEATHER_ICON[sky.weather] : chanceIcon(sky.rainChance)} size="sm" />
                {/* Two forecasts side by side leave no room for their words: the icon says it, the words stay for a reader */}
                <span className={cx("truncate", d.sessions.length > 1 && "short:sr-only")}>{known ? words.weather(sky.weather) : tx("rainChance", { chance: sky.rainChance })}</span>
                {!known && d.sessions.length > 1 ? (
                  <span aria-hidden className="lc-data hidden short:inline">
                    {sky.rainChance}%
                  </span>
                ) : null}
              </span>
            );
          })}
        </li>
      ))}
    </ol>
  );
};

/** Friday and Saturday: the days, the entries and their next run, and the batch's times beside them */
export const HillPaddock: React.FC<{
  hill: HillClimbWeekend;
  weekend: HillWeekend;
  entry: number;
  onEntry: (i: number) => void;
  who: (id: string) => HillWho;
  onGoToStart: (entry: number) => void;
  onGarage: () => void;
}> = ({ hill, weekend, entry, onEntry, who, onGoToStart, onGarage }) => {
  const tx = useTranslations("menu.hillClimb");
  const e = weekend.entries[entry];
  const friday = weekend.day === "friday";
  const over = !friday && qualifyingOver(weekend);
  const rows = friday ? [] : timingRows(qualifying(weekend, e.batch), who, tx);
  const practised = weekend.entries.some((x) => bestOf(x.practice) !== null);

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] short:gap-2">
      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <DayStrip weekend={weekend} />

        {weekend.entries.length > 1 ? (
          <div role="radiogroup" aria-label={tx("yourCars")} className="grid grid-cols-2 gap-2 xl:grid-cols-4 short:grid-cols-4">
            {weekend.entries.map((x, i) => {
              const mine = friday ? null : (qualifying(weekend, x.batch).find((r) => r.id === PLAYER_ID) ?? null);
              const best = friday ? bestOf(x.practice) : (mine?.ms ?? null);
              return (
                <button
                  key={x.batch}
                  type="button"
                  role="radio"
                  aria-checked={i === entry}
                  onClick={() => onEntry(i)}
                  onPointerEnter={focusOnHover}
                  className={cx("flex min-w-0 flex-col gap-1.5 rounded-lc-tile border p-2.5 text-start", MOTION, CURSOR_TILE, i === entry ? CHOSEN_TILE : IDLE_TILE)}
                >
                  <span className="relative block h-12 w-full overflow-hidden short:hidden">
                    <SeriesCarThumb carId={x.car} />
                  </span>
                  <span className="truncate text-lc-ui-sm font-semibold text-lc-chalk">{tx(`batch.${x.batch}`)}</span>
                  <span className="lc-hint flex items-center justify-between gap-2">
                    <span className="lc-data truncate">
                      <bdi>{best !== null ? formatLapTime(best) : tx("noTimeYet")}</bdi>
                    </span>
                    {friday ? null : mine?.ms ? (
                      <Badge tone={mine.place <= SHOOTOUT_ENTRIES ? "good" : "warn"} size="sm">
                        {tx("place", { place: mine.place })}
                      </Badge>
                    ) : (
                      <span className="lc-data">{tx("runsDone", { done: x.quali.length, of: QUALI_RUNS })}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {nextSession(weekend, entry) ? (
          <NextRun hill={hill} weekend={weekend} entry={entry} who={who} onGoToStart={onGoToStart} onGarage={onGarage}>
            {friday ? (
              <Button variant="ghost" size="md" icon={<Icon name="next" />} disabled={!hill.ready} onClick={hill.toSaturday}>
                {tx(practised ? "toSaturday" : "skipPractice")}
              </Button>
            ) : null}
          </NextRun>
        ) : (
          <Card title={tx(over ? "qualifyingOver" : "entryDone")} titleAs="h2" description={tx(over ? "qualifyingOverDetail" : "entryDoneDetail")}>
            <div className="mt-2 flex flex-wrap items-center gap-2.5">
              {over ? (
                <Button variant="primary" size="lg" icon={<Icon name="chequered" />} disabled={!hill.ready} onClick={hill.toSunday} data-nav-default="">
                  {tx("toSunday")}
                </Button>
              ) : null}
              <MulliganButton hill={hill} weekend={weekend} entry={entry} />
            </div>
          </Card>
        )}
        {friday && weekend.settings.adaptive && !practised ? <p className="lc-hint m-0 px-1">{tx("practiceSetsPace")}</p> : null}
      </div>

      {friday ? (
        <Card title={tx("practiceRuns")} description={carTitle(e.car)}>
          {e.practice.length ? (
            <ol className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
              {e.practice.map((r, k) => (
                <li key={k} className="flex min-h-9 items-center justify-between gap-3 rounded-lc-row bg-lc-well/80 px-3 text-lc-ui-sm">
                  <span className="text-lc-fog">{tx("runN", { n: k + 1 })}</span>
                  <span className={cx("lc-data font-bold", runMs(r) !== null && runMs(r) === bestOf(e.practice) ? "text-lc-gain" : "text-lc-chalk")}>
                    {runMs(r) !== null ? <bdi>{formatLapTime(r.ms!)}</bdi> : <NoTime status={r.status} />}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState icon={<Icon name="time" />}>{tx("noPractice")}</EmptyState>
          )}
        </Card>
      ) : (
        <Card title={tx("qualifyingOf", { batch: tx(`batch.${e.batch}`) })} description={tx("qualifyingRule", { count: SHOOTOUT_ENTRIES })}>
          <TimingTable label={tx("qualifyingOf", { batch: tx(`batch.${e.batch}`) })} rows={rows} cut={SHOOTOUT_ENTRIES} className="mt-2" />
        </Card>
      )}
    </div>
  );
};

