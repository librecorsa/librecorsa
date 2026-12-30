"use client";

/** What the hill climb weekend's screens share: its words, the forecast's look and the timing table */
import React, { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { carTitle } from "@/components/career/career-ui";
import { formatDelta, formatLapTime } from "@/components/hud/hud-format";
import { cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PlayerTag } from "@/components/ui/badges";
import { Icon, type IconName } from "@/components/ui/icons";
import { motionMode } from "@/components/ui/motion";
import type { HillBatchId } from "@/lib/hillclimb/batches";
import type { HillSessionId } from "@/lib/hillclimb/forecast";
import type { HillRunStatus } from "@/lib/hillclimb/pace";
import { hillDrivers } from "@/lib/hillclimb/rivals";
import { isFestival } from "@/lib/hillclimb/venue";
import { PLAYER_ID, type HillRow, type HillWeekend } from "@/lib/hillclimb/weekend";
import type { WeatherPresetId } from "@/lib/sim/weather";

export type HillTx = ReturnType<typeof useTranslations<"menu.hillClimb">>;

export const WEATHER_ICON: Record<WeatherPresetId, IconName> = {
  clear: "weatherClear",
  overcast: "weatherCloud",
  light_rain: "weatherDrizzle",
  heavy_rain: "weatherRain",
  drying: "weatherDrying",
  dynamic: "weatherStorm",
};
/** A day still to come: the sky its chance of rain makes likely */
export const chanceIcon = (rainChance: number): IconName => (rainChance >= 55 ? "weatherDrizzle" : rainChance >= 25 ? "weatherCloud" : "weatherClear");

/** The weekend's name: the festival's on its own hill, a plain one on the others */
export const weekendName = (trackId: string, tx: HillTx): string => tx(isFestival(trackId) ? "festivalWeekend" : "weekend");

export const sessionName = (s: HillSessionId, tx: HillTx): string => tx(`session.${s}`);

export interface HillWho {
  name: string;
  code: string;
  color: string;
  player: boolean;
}

/** The weekend's drivers by the ids its tables use, the player among them */
export function useWho(w: HillWeekend | null, playerName: string, playerCode: string): (id: string) => HillWho {
  const drivers = useMemo(() => (w ? hillDrivers(w.seed, w.playerCode) : null), [w?.seed, w?.playerCode]); // eslint-disable-line react-hooks/exhaustive-deps
  return useCallback(
    (id) => {
      const d = id === PLAYER_ID ? null : drivers?.get(id);
      return d
        ? { name: d.name, code: d.code, color: d.color, player: false }
        : { name: playerName || playerCode, code: playerCode, color: "var(--color-lc-volt)", player: true };
    },
    [drivers, playerName, playerCode],
  );
}

export interface TimingRow {
  id: string;
  who: HillWho;
  /** The car, the batch: under the name */
  detail: string;
  place: number | null;
  /** The time, or null with the reason it has none */
  ms: number | null;
  status?: HillRunStatus | null;
  /** The leader shows their time, the others their gap to it */
  gapMs: number | null;
  /** Still to run: their time so far instead, quieter */
  waiting?: boolean;
  /** On the hill now */
  live?: boolean;
  /** One of the five who score for Driver of the Festival */
  regular?: boolean;
}

/** The engine's rows as the table draws them */
export function timingRows(rows: readonly (HillRow & { batch?: HillBatchId })[], who: (id: string) => HillWho, tx: HillTx): TimingRow[] {
  const lead = rows.find((r) => r.ms !== null)?.ms ?? null;
  return rows.map((r) => ({
    // (a driver can be in the overall table once per batch)
    id: r.batch ? `${r.batch}:${r.id}` : r.id,
    who: who(r.id),
    detail: [r.car ? carTitle(r.car) : null, r.batch ? tx(`batch.${r.batch}`) : null].filter(Boolean).join(" · "),
    place: r.ms === null ? null : r.place,
    ms: r.ms,
    status: r.ms === null ? (r.run?.status ?? null) : null,
    gapMs: r.ms !== null && lead !== null && r.ms !== lead ? r.ms - lead : null,
    regular: r.regular,
  }));
}

/** Rows keep to their driver as the order changes: each travels from where it stood */
const ROW_TRAVEL: KeyframeAnimationOptions = { duration: 450, easing: "cubic-bezier(.65,0,.35,1)" };
export function useRowTravel(order: string): React.RefObject<HTMLOListElement | null> {
  const list = useRef<HTMLOListElement | null>(null);
  const stood = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const now = new Map<string, number>();
    for (const li of list.current?.querySelectorAll<HTMLElement>("li[data-row]") ?? []) {
      const id = li.dataset.row!;
      now.set(id, li.offsetTop);
      const was = stood.current.get(id);
      if (was === undefined || was === li.offsetTop || motionMode() !== "full") continue;
      li.animate([{ transform: `translateY(${was - li.offsetTop}px)` }, { transform: "none" }], ROW_TRAVEL);
    }
    stood.current = now;
  }, [order]);
  return list;
}

/**
 * The timing table of a batch or of the whole weekend: the leader's time, then the gaps; the ones without a time at the
 * foot with the reason; `cut`: the line under the last car through
 */
export const TimingTable: React.FC<{ label: string; rows: readonly TimingRow[]; cut?: number; className?: string }> = ({ label, rows, cut, className }) => {
  const tx = useTranslations("menu.hillClimb");
  const list = useRowTravel(rows.map((r) => r.id).join(" "));
  const cutAfter = cut !== undefined && rows.filter((r) => r.place !== null).length > cut ? cut : null;
  return (
    <ol ref={list} aria-label={label} className={cx("m-0 flex list-none flex-col gap-1 p-0", className)}>
      {rows.map((r) => (
        <React.Fragment key={r.id}>
          <li
            data-row={r.id}
            data-player={r.who.player || undefined}
            className={cx(
              "flex min-h-11 items-center gap-2.5 rounded-lc-row bg-lc-well/80 px-3 py-1.5 short:min-h-9 short:py-1",
              r.who.player && "inset-ring inset-ring-lc-volt/70",
              r.waiting && !r.live && "bg-lc-well/45",
              r.live && "bg-lc-titanium inset-ring inset-ring-lc-chalk/70",
            )}
          >
            <span className={cx("lc-data w-6 shrink-0 text-center text-lc-ui-sm font-bold", r.waiting ? "text-lc-dim" : "text-lc-fog")}>{r.place ?? "–"}</span>
            {/* The driver's colour: data */}
            <span aria-hidden className="h-6 w-1 shrink-0 rounded-full" style={{ backgroundColor: r.who.color, opacity: r.waiting ? 0.45 : 1 }} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-2">
                <span className={cx("truncate text-lc-ui font-semibold", r.waiting && !r.live ? "text-lc-slate" : "text-lc-chalk")}>{r.who.name}</span>
                {r.who.player ? <PlayerTag size="sm" /> : null}
                {r.regular ? <span className="size-1.5 shrink-0 rounded-full bg-lc-slate" title={tx("regular")} role="img" aria-label={tx("regular")} /> : null}
              </span>
              {r.detail ? <span className="lc-hint truncate">{r.detail}</span> : null}
            </span>
            <span className={cx("lc-data shrink-0 text-end text-lc-ui-sm font-bold", r.waiting ? "text-lc-slate" : "text-lc-chalk")}>
              {r.ms !== null ? (
                <bdi>{r.gapMs === null || r.waiting ? formatLapTime(r.ms) : formatDelta(r.gapMs / 1000)}</bdi>
              ) : r.status ? (
                <NoTime status={r.status} />
              ) : (
                "–"
              )}
            </span>
          </li>
          {cutAfter !== null && r.place === cutAfter ? (
            <li className="flex items-center gap-3 px-3 py-0.5" aria-hidden>
              <span className="h-px flex-1 bg-lc-caution/60" />
              <span className="text-lc-micro font-semibold text-lc-caution">{tx("cutLine", { count: cutAfter })}</span>
              <span className="h-px flex-1 bg-lc-caution/60" />
            </li>
          ) : null}
        </React.Fragment>
      ))}
    </ol>
  );
};


/** Why a run has no time */
export const NoTime: React.FC<{ status: HillRunStatus }> = ({ status }) => {
  const tx = useTranslations("menu.hillClimb");
  return (
    <span className="inline-flex items-center gap-1 text-lc-loss">
      <Icon name="close" size="xs" />
      {tx(`status.${status === "clean" ? "invalid" : status}`)}
    </span>
  );
};

/** A session's road in badges: the weather and the time of day */
export const RoadBadges: React.FC<{ weather: WeatherPresetId; weatherLabel: string; timeLabel: string; gripLabel?: string }> = ({ weather, weatherLabel, timeLabel, gripLabel }) => (
  <>
    <Badge tone="neutral" size="sm" icon={WEATHER_ICON[weather]}>
      {weatherLabel}
    </Badge>
    <Badge tone="neutral" size="sm" icon="time">
      {timeLabel}
    </Badge>
    {gripLabel ? (
      <Badge tone="neutral" size="sm" icon="tyre">
        {gripLabel}
      </Badge>
    ) : null}
  </>
);

/** Weather, time of day and grip as the game names them elsewhere (game.json) */
export function useRoadWords() {
  const tg = useTranslations("game");
  const camel = (id: string) => id.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return {
    weather: (w: WeatherPresetId) => tg(`weather.${camel(w)}` as "weather.clear"),
    time: (t: string) => tg(`timeOfDay.${camel(t)}` as "timeOfDay.noon"),
    grip: (g: string) => tg(`grip.${g}` as "grip.green"),
  };
}
