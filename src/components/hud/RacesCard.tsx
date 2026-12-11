"use client";

import React, { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { countdownLabel, nextRaceSlot, RACE_JOIN_CUTOFF_MS } from "@/lib/net/race-schedule";
import {
  fetchDriverRecord,
  fetchRaceWaiting,
  fetchWeekRaceResults,
  type DriverRecord,
  type RaceWaiting,
  type ScheduledRaceInfo,
  type WeekStanding,
} from "@/lib/net/race-results";
import { challengeAt } from "@/lib/net/weekly-challenge";
import { startTypeForClass, vehicleClassOf } from "@/lib/net/wire";
import { raceStartSuffix } from "@/lib/sim/race-setup";
import type { ScheduledRaceStatus } from "@/lib/sim/multiplayer-sync";
import { Button, Card } from "@/components/ui";
import { Badge, StatusDot } from "@/components/ui/Badge";
import { PositionBadge } from "@/components/ui/badges";
import { Icon } from "@/components/ui/icons";
import type { RaceRulesSummary } from "@/lib/sim/race-entry";
import { RaceRulesBadges } from "./RaceRulesBadges";
import { withBasePath } from "@/lib/base-path";
import { countSupportPress } from "@/lib/support-press";
import { useStoreBuild } from "@/lib/use-store-build";

const SUPPORT_LINK = "text-lc-chalk underline decoration-lc-keyline underline-offset-2 hover:decoration-lc-chalk";

export interface RacesCardProps {
  /** A circuit's name, and the name of a race's car (its `car`, else its vehicle's) */
  trackName: (trackId: string) => string;
  carTitle: (race: Pick<ScheduledRaceInfo, "vehicle" | "car">) => string;
  /** False for a race whose circuit or car this copy of the game hasn't got */
  available: (race: ScheduledRaceInfo) => boolean;
  /** Seconds between races */
  slotS: number;
  /** This player's entry in the next one */
  entry: ScheduledRaceStatus;
  /** The race entered, as its server said it (null when not entered, or before its welcome) */
  joined: ScheduledRaceInfo | null;
  /** Who is in the race this player entered */
  entrants: { id: string; name: string; code: string; me: boolean }[];
  /** The split of the race this player is in, and how many it seats (its lobby's; absent from an older server) */
  split?: number;
  seats?: number;
  /**
   * What a race holds every car to (its week's assists and realism, the setup, the track), for the race shown (null
   * before the schedule is read): said before the grid
   */
  rulesOf?: (race: ScheduledRaceInfo | null) => RaceRulesSummary;
  /** The name the player races under: their record is shown by it */
  driverName?: string;
  /** Enters the next race: the one named, its car taken before the entry goes in (null before the schedule is read) */
  onJoin: (race: ScheduledRaceInfo | null) => void;
  onLeave: () => void;
  /**
   * Out on track to practise on the race's circuit and car until its start, which puts the car on the grid (absent while
   * the race's circuit is still loading)
   */
  onPractise?: () => void;
}

/** The device's own time zone: a race's start is said in the player's time (the app's formats default to UTC) */
const localTimeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
})();

/** How many races the card lists: the next one and the two after */
const LISTED_RACES = 3;

/** How often the card asks who is waiting, while the player is not in the race and the tab is visible */
const WAITING_POLL_MS = 30_000;

/**
 * The scheduled races: the next one (or the one entered), when it starts, who is waiting for it, and the button to join;
 * then the next three as the server will run them, so a player can choose one and practise for it
 */
export const RacesCard: React.FC<RacesCardProps> = ({
  trackName,
  carTitle,
  available,
  slotS,
  entry,
  joined,
  entrants,
  split,
  seats,
  rulesOf,
  driverName,
  onJoin,
  onLeave,
  onPractise,
}) => {
  const tx = useTranslations("hud.racesCard");
  const rx = useTranslations("hud.raceRules");
  const format = useFormatter();
  const storeBuild = useStoreBuild();
  // The countdown ticks every second
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const entered = entry.state === "joined" && entry.startsMs !== null;
  const joining = entry.state === "joining" || (entry.state === "joined" && entry.startsMs === null);
  // The race clicked, held while its entry goes in: the card never rolls on to the next race meanwhile, even once this
  // one's entries close (playtest 4 Dec 2026 #2); the server's welcome says which race it is
  const [clicked, setClicked] = useState<{ race: ScheduledRaceInfo | null; startsMs: number } | null>(null);
  useEffect(() => {
    if (!joining) setClicked(null);
  }, [joining]);
  // In the race, its lobby lists everyone; outside it, the race server is asked (and says the next races)
  const [waiting, refresh] = useRaceWaiting(!entered);
  // The races still open to join, on the server's word: a race whose entries have closed drops off, and the list is
  // asked for again
  const upcoming = (waiting?.races ?? []).filter((r) => r.startsMs !== null && r.startsMs - RACE_JOIN_CUTOFF_MS > now);
  const stale = waiting !== null && waiting.races.length > 0 && upcoming.length < Math.min(LISTED_RACES, waiting.races.length);
  useEffect(() => {
    if (stale && !entered) refresh();
  }, [stale, entered, refresh]);
  const held = joining ? clicked : null;
  const shown = entered ? joined : held ? held.race : (upcoming[0] ?? null);
  const rules = rulesOf?.(shown);
  const startsMs =
    entered && entry.startsMs !== null ? entry.startsMs : held ? held.startsMs : (shown?.startsMs ?? nextRaceSlot(now, slotS).startsMs);
  const join = () => {
    setClicked({ race: shown, startsMs });
    onJoin(shown);
  };
  const every = slotS % 60 === 0 ? `${slotS / 60} min` : `${slotS} s`;
  const racing = entered && now >= startsMs;
  const results = useRaceResults(driverName, entry.state);
  const alone = entered && entrants.length <= 1;
  const canJoin = shown === null || available(shown);
  // The list: the races after the one entered while in one, else the next ones
  const listed = (entered ? upcoming.filter((r) => r.startsMs !== null && r.startsMs > startsMs) : upcoming).slice(0, LISTED_RACES);

  const countdown = {
    big: (chunks: React.ReactNode) => <span className="lc-mono text-[44px] leading-none font-bold">{chunks}</span>,
    small: (chunks: React.ReactNode) => <span className="lc-body">{chunks}</span>,
  };

  return (
    <Card
      title={shown ? trackName(shown.trackId) : tx("region")}
      description={
        shown
          ? `${shown.raceMinutes !== undefined ? tx("descriptionTimed", { car: carTitle(shown), minutes: shown.raceMinutes }) : tx("description", { car: carTitle(shown), laps: shown.laps, interval: every })}${raceStartSuffix(startTypeForClass(vehicleClassOf(shown.vehicle)), " · ")}`
          : undefined
      }
      bodyClassName="gap-4"
      aria-label={tx("region")}
    >
      <div className="flex items-baseline gap-3" aria-live="off">
        {racing
          ? tx.rich("racing", countdown)
          : tx.rich(entered ? "toStart" : "toNextRace", { ...countdown, time: countdownLabel(startsMs, now) })}
      </div>
      {rules ? <RaceRulesBadges rules={rules} /> : null}
      {/* The long race has free pit stops, unlike the other open races: fresh tyres, or a harder one that lasts */}
      {shown?.raceMinutes !== undefined ? <p className="lc-hint m-0">{tx("longRaceTyres")}</p> : null}

      {entered ? (
        <>
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={tx("entrants")}>
            {entrants.map((e) => (
              <li key={e.id}>
                <Badge tone={e.me ? "player" : "neutral"} variant={e.me ? "outline" : "soft"}>
                  {e.code} · {e.name}
                </Badge>
              </li>
            ))}
          </ul>
          {seats !== undefined ? <SeatsLine split={split ?? 1} count={entrants.length} seats={seats} /> : null}
          <p className="lc-hint m-0">{tx(alone ? "enteredAlone" : "entered")}</p>
          {/* Waiting is time on track: the race takes the car to its grid half a minute before the lights (#13) */}
          {onPractise && !racing ? <p className="lc-hint m-0">{tx("practiseHint")}</p> : null}
          <div className="flex flex-wrap items-center gap-2.5">
            {onPractise && !racing ? (
              <Button variant="primary" icon={<Icon name="drive" />} onClick={onPractise}>
                {tx("practise")}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onLeave}>
              {tx("leave")}
            </Button>
          </div>
          {/* While waiting for the start: what keeps these races running, one quiet line (no payment links in the
              store builds). The support page opens in a new tab, so the place in the race is kept */}
          {storeBuild ? null : (
            <p className="lc-hint m-0">
              {tx.rich("donations", {
                link: (chunks) => (
                  <a href={withBasePath("/support")} target="_blank" rel="noopener" onClick={() => countSupportPress("waiting-room", "page")} className={SUPPORT_LINK}>
                    {chunks}
                  </a>
                ),
              })}
            </p>
          )}
        </>
      ) : (
        <>
          {waiting ? <WaitingLine waiting={waiting} /> : null}
          {waiting?.seats !== undefined ? <OpenSplitLine waiting={waiting} seats={waiting.seats} /> : null}
          <Button variant="primary" block loading={joining} disabled={!canJoin} onClick={join}>
            {tx("join")}
          </Button>
          {joining ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p role="status" className="lc-hint m-0">
                {tx("joiningRace", {
                  time: format.dateTime(new Date(startsMs), { hour: "2-digit", minute: "2-digit", timeZone: localTimeZone }),
                })}
              </p>
              <Button variant="secondary" onClick={onLeave}>
                {tx("cancelJoin")}
              </Button>
            </div>
          ) : (
            <p className="lc-hint m-0">{tx(canJoin ? "gridRule" : "unavailable")}</p>
          )}
          {entry.state === "error" && entry.text ? (
            <p role="alert" className="m-0 flex items-start gap-2 text-[13px] leading-snug font-medium text-lc-loss">
              <Icon name="error" size="xs" className="mt-0.5" />
              {entry.text}
            </p>
          ) : null}
        </>
      )}

      {listed.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-lc-line pt-4">
          <h4 className="lc-row-label m-0">{tx("nextRaces")}</h4>
          <ol className="m-0 flex list-none flex-col p-0">
            {listed.map((r) => (
              <li key={r.index ?? r.startsMs} className="flex min-h-9 items-center gap-3 border-b border-white/5 py-1 last:border-b-0">
                <span className="lc-mono min-w-12 shrink-0 text-[13px] font-bold whitespace-nowrap text-lc-chalk">
                  {format.dateTime(new Date(r.startsMs ?? 0), { hour: "2-digit", minute: "2-digit", timeZone: localTimeZone })}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[14px] font-semibold" title={trackName(r.trackId)}>
                    {trackName(r.trackId)}
                  </span>
                  <span className="truncate text-[12px] text-lc-fog">
                    {r.raceMinutes !== undefined ? tx("raceCarTimed", { car: carTitle(r), minutes: r.raceMinutes }) : tx("raceCar", { car: carTitle(r), laps: r.laps })}
                  </span>
                </span>
                {r.raceMinutes !== undefined ? (
                  <Badge tone="neutral" variant="soft">
                    {tx("long")}
                  </Badge>
                ) : null}
                {r.fixedSetup ? (
                  <Badge tone="neutral" variant="soft">
                    {rx("fixedSetup")}
                  </Badge>
                ) : null}
                {r.weekly ? (
                  <Badge tone="neutral" variant="soft">
                    {tx("weekly")}
                  </Badge>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {results && (results.standings.length > 0 || (results.record?.starts ?? 0) > 0) ? (
        <RaceResultsLines standings={results.standings} record={results.record} />
      ) : null}
    </Card>
  );
};

const bold = (chunks: React.ReactNode) => <span className="font-semibold text-lc-chalk">{chunks}</span>;

/** The places taken in the player's split: "14 / 20 places taken", or "Split 2 · 3 / 20" in a split past the first */
const SeatsLine: React.FC<{ split: number; count: number; seats: number }> = ({ split, count, seats }) => {
  const tx = useTranslations("hud.racesCard");
  return (
    <p className="lc-mono m-0 text-[13px] leading-snug text-lc-fog" aria-live="polite">
      {split > 1 ? tx.rich("inSplit", { split, count, seats, b: bold }) : tx.rich("seatsTaken", { count, seats, b: bold })}
    </p>
  );
};

/** Before joining: "14 / 20 places taken", or with splits open "Split 1 full · Split 2 3 / 20", where a new entry goes */
const OpenSplitLine: React.FC<{ waiting: RaceWaiting; seats: number }> = ({ waiting: w, seats }) => {
  const tx = useTranslations("hud.racesCard");
  const splits = w.splits && w.splits.length > 0 ? w.splits : [w.waiting];
  const open = splits.length;
  return (
    <p className="lc-mono m-0 text-[13px] leading-snug text-lc-fog">
      {open > 1
        ? tx.rich("splitOpen", { full: open - 1, split: open, count: splits[open - 1], seats, b: bold })
        : tx.rich("seatsTaken", { count: splits[0], seats, b: bold })}
    </p>
  );
};

/** "2 drivers waiting: Al, Bea", or that nobody is yet */
const WaitingLine: React.FC<{ waiting: RaceWaiting }> = ({ waiting: w }) => {
  const tx = useTranslations("hud.racesCard");
  const shown = w.names.slice(0, 3);
  const more = w.waiting - shown.length;
  const values = {
    count: w.waiting,
    names: shown.join(", "),
    more,
    b: (chunks: React.ReactNode) => <span className="font-semibold text-lc-chalk">{chunks}</span>,
  };
  return (
    <p className="m-0 flex items-center gap-2.5 text-[14px] leading-snug" aria-live="polite">
      <StatusDot tone={w.waiting > 0 ? "good" : "neutral"} />
      {w.waiting === 0 ? (
        <span className="text-lc-slate">{tx("nobodyWaiting")}</span>
      ) : (
        <span className="min-w-0 text-lc-fog">
          {tx.rich(shown.length === 0 ? "waiting" : more > 0 ? "waitingNamesMore" : "waitingNames", values)}
        </span>
      )}
    </p>
  );
};

/**
 * Who is waiting for the next race and the next races, asked again every few seconds while `active`, and at once on
 * `refresh()` (a listed race has closed). The last answer stays while not active (the races after the one entered)
 */
function useRaceWaiting(active: boolean): [RaceWaiting | null, () => void] {
  const [waiting, setWaiting] = useState<RaceWaiting | null>(null);
  const [asked, setAsked] = useState(0);
  const refresh = React.useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const ask = () =>
      void fetchRaceWaiting().then((w) => {
        if (live) setWaiting(w);
      });
    ask();
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") ask();
    }, WAITING_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [active, asked]);
  return [waiting, refresh];
}

/** The week's top drivers and the player's own record, read again when the player's entry changes (after a race) */
function useRaceResults(driverName: string | undefined, entryState: ScheduledRaceStatus["state"]) {
  const [results, setResults] = useState<{ standings: WeekStanding[]; record: DriverRecord | null } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([fetchWeekRaceResults(challengeAt(Date.now()).id), driverName ? fetchDriverRecord(driverName) : Promise.resolve(null)]).then(
      ([week, record]) => {
        if (live) setResults(week ? { standings: week.standings, record } : null);
      }
    );
    return () => {
      live = false;
    };
  }, [driverName, entryState]);
  return results;
}

/** This week's top five by wins then podiums, and the player's record in one line */
const RaceResultsLines: React.FC<{ standings: WeekStanding[]; record: DriverRecord | null }> = ({ standings, record }) => {
  const tx = useTranslations("hud.racesCard");
  return (
    <div className="flex flex-col gap-2 border-t border-lc-line pt-4">
      {standings.length === 0 ? null : (
        <>
        <h4 className="lc-row-label m-0">{tx("topDrivers")}</h4>
        <ol className="m-0 flex list-none flex-col p-0">
          {standings.slice(0, 5).map((s, i) => (
            <li key={`${s.name}-${i}`} className="flex h-9 items-center justify-between gap-3 border-b border-white/5 last:border-b-0">
              <span className="flex min-w-0 items-center gap-2.5">
                <PositionBadge position={i + 1} size="sm" className="min-w-10" />
                <span className="truncate text-[14px] font-semibold" title={s.name}>{s.name}</span>
              </span>
              <span className="lc-mono shrink-0 text-[12px] font-bold text-lc-fog">
                {tx("winsPodiums", { wins: s.wins, podiums: s.podiums })}
              </span>
            </li>
          ))}
        </ol>
        </>
      )}
      {record && record.starts > 0 ? (
        <p className="lc-hint m-0">
          {record.bestFinish !== null
            ? tx("recordBest", { starts: record.starts, wins: record.wins, podiums: record.podiums, best: record.bestFinish })
            : tx("record", { starts: record.starts, wins: record.wins, podiums: record.podiums })}
        </p>
      ) : null}
    </div>
  );
};
