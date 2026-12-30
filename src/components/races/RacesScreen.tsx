"use client";

/**
 * The open races on the Multiplayer screen: Race A, B and C each on a card (when it starts, who is in it, the player's
 * qualifying time and where it would have put them, Enter and Qualify), and under them the week's championship, what
 * comes next and the way into a private room. Race A is on a new pair every start and has no qualifying: its card has
 * the player's lap on the pair's open board, which sets its grid. Entered in the race about to start, that race stands over the cards with
 * its lobby.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import type { RemoteBoard } from "@/lib/net/leaderboard";
import { countdownLabel, RACE_JOIN_CUTOFF_MS } from "@/lib/net/race-schedule";
import { CALL_BEFORE_MS, RACE_SERIES, RACE_SERIES_IDS, racesOverlap, type RaceSeriesId, type SeriesEntry } from "@/lib/net/race-series";
import type { ScheduledRaceInfo } from "@/lib/net/race-results";
import { placeOnGrid, type SeriesBoard, type SeriesCardData } from "@/lib/net/series-client";
import type { QualifyingChallenge, TimeTrialEvent } from "@/lib/net/weekly-challenge";
import type { ScheduledRaceStatus } from "@/lib/sim/multiplayer-sync";
import type { BookableRace, RaceBooking } from "@/lib/sim/race-bookings";
import type { RaceRulesSummary } from "@/lib/sim/race-entry";
import { safetyExitNote, type SafetyExit } from "@/lib/net/safety-rating";
import type { TimeOfDayId } from "@/lib/sim/weather";
import { raceStartSuffix } from "@/lib/sim/race-setup";
import { startTypeForClass, vehicleClassOf } from "@/lib/net/wire";
import { TRACKS, venueHeroUrl, venueOf } from "@/lib/track-registry";
import { anyCarById, anyCarForVehicle, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import { withBasePath } from "@/lib/base-path";
import { countSupportPress } from "@/lib/support-press";
import { useStoreBuild } from "@/lib/use-store-build";
import { CarThumb } from "@/components/menu/CarThumb";
import { CarClassTag } from "@/components/menu/menu-content-ui";
import { formatLapTime } from "@/components/hud/hud-format";
import { Clipped } from "@/components/board/Clipped";
import { RaceRulesBadges } from "@/components/hud/RaceRulesBadges";
import { Button, Card, ConfirmDialog, Skeleton, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import type { IconName } from "@/components/ui/icons/registry";
import { cx, MOTION } from "@/components/ui/styles";
import { ChampionshipCard } from "./ChampionshipCard";
import { NextRacesCard } from "./NextRacesCard";
import { QualifyingBoardModal } from "./QualifyingBoardModal";
import { LOCAL_TIME_ZONE, minuteDate } from "./local-time";

export interface RacesScreenProps {
  trackName: (trackId: string) => string;
  carTitle: (race: Pick<ScheduledRaceInfo, "vehicle" | "car">) => string;
  /** False for a race whose circuit or car this copy of the game hasn't got */
  available: (race: Pick<ScheduledRaceInfo, "trackId" | "vehicle">) => boolean;
  rulesOf: (race: ScheduledRaceInfo) => RaceRulesSummary;
  driverName: string;
  /** This player's entry in the race about to start, that race as its server said it, and who is in it */
  entry: ScheduledRaceStatus;
  joined: ScheduledRaceInfo | null;
  entrants: { id: string; name: string; code: string; me: boolean }[];
  split?: number;
  seats?: number;
  safetyExit?: SafetyExit;
  /** Races entered ahead (race-bookings.ts) */
  bookings: readonly RaceBooking[];
  /** A time trial's or a race's qualifying board, with the player's place on it; null when it can't be read */
  loadBoard: (trial: TimeTrialEvent) => Promise<RemoteBoard | null>;
  /** A circuit and car's open board, with the player's place on it; null when it can't be read */
  loadOpenBoard: (pair: Pick<ScheduledRaceInfo, "trackId" | "vehicle">) => Promise<RemoteBoard | null>;
  /** Changes when a board may have changed (a lap went up) */
  boardVersion: number;
  /** Takes a place in a race, giving up the one it overlaps (`instead`) */
  onEnter: (race: BookableRace, instead: RaceBooking | null) => void;
  /** Gives up a place in a race ahead */
  onCancel: (index: number) => void;
  /** Out of the race about to start */
  onLeave: () => void;
  /** To the race whose call is out */
  onGo: (index: number) => void;
  onQualify: (trial: QualifyingChallenge) => void;
  /** Out on the circuit of the race entered, in its car, until its grid (absent while the circuit still loads) */
  onPractise?: () => void;
}

const carOf = (race: Pick<ScheduledRaceInfo, "vehicle" | "car">): CarDefinition | undefined =>
  (race.car ? anyCarById(race.car as CarId) : undefined) ?? anyCarForVehicle(race.vehicle);

const TIME_ICON: Partial<Record<TimeOfDayId, IconName>> = { golden_hour: "goldenHour", dusk: "dusk", night: "night", dawn: "dawn" };

/** Now, every second: the countdowns */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** The board a race's grid is set by: its qualifying's, or its pair's open one */
const boardKeyOf = (card: SeriesCardData): string => card.qualifying?.id ?? `${card.race.trackId}|${card.race.vehicle}`;

/** The player's time on the board each race's grid is set by: read when the boards change and when a lap goes up */
function useGridTimes(board: SeriesBoard | null, p: Pick<RacesScreenProps, "loadBoard" | "loadOpenBoard" | "boardVersion" | "driverName">) {
  const [boards, setBoards] = useState<Readonly<Record<string, RemoteBoard | null>>>({});
  const { loadBoard, loadOpenBoard, boardVersion, driverName } = p;
  const keys = board ? RACE_SERIES_IDS.map((id) => boardKeyOf(board[id])).join() : "";
  const cards = useMemo(() => (board ? RACE_SERIES_IDS.map((id) => board[id]) : []), [keys]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    for (const card of cards) {
      const key = boardKeyOf(card);
      void (card.qualifying ? loadBoard(card.qualifying) : loadOpenBoard(card.race)).then((b) => {
        if (live) setBoards((prev) => ({ ...prev, [key]: b ?? prev[key] ?? null }));
      });
    }
    return () => {
      live = false;
    };
  }, [cards, loadBoard, loadOpenBoard, boardVersion, driverName]);
  return boards;
}

export const RacesScreen: React.FC<
  RacesScreenProps & {
    /** The three races; null before the server's first answer */
    board: SeriesBoard | null;
    /** The server answered without them (out of reach) */
    failed: boolean;
    onRefresh: () => void;
    /** The way into a private room, under the cards */
    room: React.ReactNode;
  }
> = ({ board, failed, onRefresh, room, ...p }) => {
  const tx = useTranslations("hud.openRaces");
  const now = useNow();
  const boards = useGridTimes(board, p);
  const [lead, setLead] = useState<RaceSeriesId>("a");
  const [asking, setAsking] = useState<{ race: BookableRace; instead: RaceBooking | null } | null>(null);
  const [shownBoard, setShownBoard] = useState<RaceSeriesId | null>(null);

  // A card whose entries have closed: the answer with the next start is asked for at once
  const stale = board !== null && RACE_SERIES_IDS.some((id) => board[id].startsMs - RACE_JOIN_CUTOFF_MS <= now);
  useEffect(() => {
    if (stale) onRefresh();
  }, [stale, onRefresh]);

  const inRace = p.entry.state === "joining" || p.entry.state === "joined";
  const joinedEntry: SeriesEntry | null = inRace && p.joined?.series && p.joined.startsMs !== null ? { series: p.joined.series, startsMs: p.joined.startsMs } : null;

  const enter = (race: BookableRace, instead: RaceBooking | null) => {
    // Three quarters of an hour is a lot to be asked for by one button: said first
    if (race.series === "c") setAsking({ race, instead });
    else p.onEnter(race, instead);
  };

  return (
    <div className="@container flex min-w-0 flex-col gap-3.5">
      {inRace ? <JoinedRace {...p} now={now} board={board} /> : null}
      {p.entry.state === "error" && p.entry.text ? (
        <p role="alert" className="m-0 flex items-start gap-2 text-lc-ui-sm leading-snug font-medium text-lc-loss">
          <Icon name="error" size="xs" className="mt-0.5" />
          {p.entry.text}
        </p>
      ) : null}
      {board === null && failed ? (
        <Card aria-label={tx("region")} bodyClassName="items-start gap-3">
          <p className="lc-body m-0">{tx("loadFailed")}</p>
          <Button variant="secondary" size="sm" icon={<Icon name="refresh" />} onClick={onRefresh}>
            {tx("retry")}
          </Button>
        </Card>
      ) : (
        <div role="list" aria-label={tx("region")} className="grid grid-cols-1 gap-3.5 @3xl:grid-cols-3">
          {RACE_SERIES_IDS.map((id) => {
            const card = board?.[id];
            if (!card) return <RaceCardSkeleton key={id} series={id} />;
            const entry = { series: id, startsMs: card.startsMs };
            const mine = p.bookings.find((b) => b.race.index === card.index) ?? null;
            const same = joinedEntry?.series === id && Math.abs(joinedEntry.startsMs - card.startsMs) < 30_000;
            const other = mine || same ? null : (p.bookings.find((b) => racesOverlap(b.race, entry)) ?? null);
            const clash = other?.race ?? (joinedEntry && !same && racesOverlap(joinedEntry, entry) ? joinedEntry : null);
            return (
              <RaceCard
                key={id}
                {...p}
                card={card}
                now={now}
                lead={lead === id && !inRace}
                onLead={() => setLead(id)}
                mine={mine}
                joined={same}
                clash={clash}
                times={boards[boardKeyOf(card)]}
                onEnter={(race) => enter(race, other)}
                onBoard={() => setShownBoard(id)}
              />
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-1 items-stretch gap-3.5 @3xl:grid-cols-3">
        <ChampionshipCard driverName={p.driverName} refreshKey={`${p.entry.state}|${p.boardVersion}`} />
        <NextRacesCard board={board} trackName={p.trackName} carTitle={p.carTitle} />
        {room}
      </div>
      <ConfirmDialog
        tone="info"
        open={asking !== null}
        title={tx("longTitle", { minutes: RACE_SERIES.c.targetMin })}
        confirmLabel={tx("longConfirm")}
        cancelLabel={tx("longCancel")}
        onConfirm={() => {
          if (asking) p.onEnter(asking.race, asking.instead);
          setAsking(null);
        }}
        onCancel={() => setAsking(null)}
      >
        {tx("longBody", { minutes: RACE_SERIES.c.targetMin, stops: RACE_SERIES.c.pitStops ?? 0 })}
      </ConfirmDialog>
      <QualifyingBoardModal
        card={shownBoard && board ? board[shownBoard] : null}
        times={shownBoard && board ? boards[boardKeyOf(board[shownBoard])] : undefined}
        circuit={shownBoard && board ? p.trackName(board[shownBoard].race.trackId) : ""}
        driverName={p.driverName}
        onClose={() => setShownBoard(null)}
      />
    </div>
  );
};

/** The circuit's photo behind a card, darkened towards the text */
const CardPhoto: React.FC<{ trackId: string }> = ({ trackId }) => {
  const venue = venueOf(trackId);
  const [failed, setFailed] = useState(false);
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden @3xl:inset-x-0 @3xl:top-0 @3xl:bottom-auto @3xl:h-43 short:@3xl:h-28">
      {venue && !failed ? (
        <img src={withBasePath(venueHeroUrl(venue.id, 960))} alt="" onError={() => setFailed(true)} className="size-full object-cover object-center" />
      ) : null}
      <div className="absolute inset-0 bg-linear-to-b from-lc-carbon/70 to-lc-carbon @3xl:from-lc-void/40 @3xl:via-lc-void/5 @3xl:via-45%" />
    </div>
  );
};

const CARD = "relative isolate flex min-w-0 flex-col overflow-hidden rounded-lc-card border bg-lc-carbon/82 inset-shadow-lc-edge";

/** The race's name on its photo, and how often it starts beside it; under it in a language whose words don't fit the row */
const RaceName: React.FC<{ series: RaceSeriesId; children?: React.ReactNode }> = ({ series, children }) => {
  const tx = useTranslations("hud.openRaces");
  return (
    <div className="relative flex flex-wrap justify-between gap-x-3 gap-y-1 px-3.5 pt-3.5 @3xl:absolute @3xl:inset-x-4.5 @3xl:top-4 @3xl:p-0">
      <h3 className="lc-h1 m-0 text-lc-chalk">{tx("name", { series })}</h3>
      {children ? <span className="hidden text-lc-ui-sm font-medium text-lc-chalk hud-text-shadow @3xl:block">{children}</span> : null}
    </div>
  );
};

/** A card's button: without its icon where three cards share a small screen */
const HALF = "@3xl:@max-6xl:[&_span[aria-hidden]]:hidden";
const CARD_BODY = "relative flex flex-1 flex-col gap-2.5 p-3.5 @3xl:mt-43 short:@3xl:mt-28 @3xl:gap-3 @3xl:px-4.5 @3xl:pt-3 @3xl:pb-4.5";

const RaceCard: React.FC<
  Omit<RacesScreenProps, "onEnter" | "joined"> & {
    card: SeriesCardData;
    now: number;
    lead: boolean;
    onLead: () => void;
    /** The place held in it */
    mine: RaceBooking | null;
    /** The player is in its lobby, or racing it */
    joined: boolean;
    /** The race entered that it overlaps */
    clash: SeriesEntry | null;
    /** The board its grid is set by; undefined while it is read, null when it can't be */
    times: RemoteBoard | null | undefined;
    onEnter: (race: BookableRace) => void;
    onBoard: () => void;
  }
> = ({ card, now, lead, onLead, mine, joined, clash, times, onEnter, onBoard, ...p }) => {
  const tx = useTranslations("hud.openRaces");
  const rx = useTranslations("hud.raceRules");
  const format = useFormatter();
  const { series, race, qualifying } = card;
  const spec = RACE_SERIES[series];
  const car = carOf(race);
  const rules = p.rulesOf(race);
  const here = p.available(race);
  const open = card.startsMs - RACE_JOIN_CUTOFF_MS > now;
  const clock = (ms: number) => format.dateTime(minuteDate(ms), { hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE });
  const me = times?.me ?? null;
  // (a board that couldn't be read keeps nobody out: the race server has the last word)
  const needsTime = spec.needsTime === true && !me && times !== null;
  const seats = card.seats;
  const variant = lead ? "primary" : "secondary";
  const entered = mine !== null || joined;
  // Its call is out: the place is held until the player comes
  const called = mine !== null && card.startsMs - now <= CALL_BEFORE_MS;
  const bookable: BookableRace = { ...race, index: card.index, startsMs: card.startsMs, series };
  const enteredMark = entered ? (
    <span className="inline-flex items-center gap-1.5 text-lc-ui-sm font-semibold text-lc-gain @3xl:-me-1 @3xl:-mt-0.5 @3xl:rounded-lc-nub @3xl:bg-lc-void/75 @3xl:px-2 @3xl:py-1">
      <Icon name="check" />
      {tx(mine?.state === "asking" ? "entering" : "entered")}
    </span>
  ) : null;
  const qualify = (label: "qualify" | "improve" | "qualifyToEnter", as: "primary" | "secondary", className?: string) =>
    qualifying ? (
      <Button variant={as} className={className ?? HALF} icon={<Icon name="time" />} onClick={() => p.onQualify(qualifying)}>
        {tx(me && label === "qualify" ? "improve" : label)}
      </Button>
    ) : null;
  return (
    <article
      role="listitem"
      aria-label={tx("name", { series })}
      onPointerEnter={onLead}
      onFocusCapture={onLead}
      className={cx(CARD, MOTION, lead ? "border-lc-volt shadow-lc-focus" : "border-white/9")}
    >
      <CardPhoto trackId={race.trackId} />
      {car ? (
        <div aria-hidden className="absolute end-1 top-1 h-28 w-48 @3xl:top-15 @3xl:h-32 @3xl:w-56 short:@3xl:top-9 short:@3xl:h-20 short:@3xl:w-36">
          <CarThumb car={car} className="drop-shadow-lc-car" />
        </div>
      ) : null}
      <RaceName series={series}>{enteredMark ?? tx("every", { series })}</RaceName>
      <div className={cx(CARD_BODY, "-mt-1")}>
        <div className="flex min-w-0 flex-col gap-1 pe-40 @3xl:gap-1.5 @3xl:pe-0">
          {/* Circuit names are English: a Turkish page would write their capitals with a dotted I */}
          <h4 lang="en" className="lc-h3 m-0">
            <Clipped text={p.trackName(race.trackId)} className="line-clamp-2 @3xl:line-clamp-1" />
          </h4>
          <span className="flex min-w-0 items-center gap-2.5 text-lc-ui text-lc-fog">
            <span className="truncate">{p.carTitle(race)}</span>
            {car ? (
              <span className="hidden @3xl:block">
                <CarClassTag car={car} size="sm" />
              </span>
            ) : null}
          </span>
        </div>
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0 text-lc-ui-sm text-lc-fog">
          <Fact icon={race.pitStops ? "pitLane" : "chequered"}>
            {race.raceMinutes !== undefined
              ? tx("timed", { minutes: race.raceMinutes, stops: race.pitStops ?? 0 })
              : tx("laps", { laps: race.laps, minutes: spec.targetMin })}
          </Fact>
          <Fact icon="garage">{tx(rules.ownSetup ? "ownSetup" : "fixedSetup")}</Fact>
          {rules.timeOfDayEnd && rules.timeOfDay ? (
            <Fact icon={TIME_ICON[rules.timeOfDayEnd] ?? "day"}>{tx("movingTime", { span: `${rules.timeOfDay}_${rules.timeOfDayEnd}` })}</Fact>
          ) : race.timeOfDay ? (
            <Fact icon={TIME_ICON[race.timeOfDay] ?? "day"}>{rx("timeOfDay", { time: race.timeOfDay })}</Fact>
          ) : null}
        </ul>
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {/* ui-allow: text-arbitrary the card's display figure, between the title sizes and a tile's */}
          <span className="lc-mono text-[36px] leading-none font-bold">{countdownLabel(card.startsMs, now)}</span>
          <span className="text-lc-ui-sm text-lc-slate">
            {seats !== undefined && card.waiting <= seats
              ? tx("startsSeats", { time: clock(card.startsMs), count: card.waiting, seats })
              : tx("starts", { time: clock(card.startsMs), count: card.waiting })}
          </span>
          {enteredMark ? <span className="@3xl:hidden">{enteredMark}</span> : null}
        </div>
        <Well className="flex min-h-15 items-center gap-2 py-2 ps-3 pe-1.5 text-lc-ui-sm">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            {times === undefined ? (
              <>
                <Skeleton shape="line" className="w-2/3" />
                <Skeleton shape="line" className="h-2.5 w-1/2" />
              </>
            ) : me ? (
              <>
                <span>
                  {tx.rich("yourTime", { time: formatLapTime(me.entry.lapTimeMs), rank: me.rank, total: times?.total ?? me.rank, b: mono, s: quiet })}
                </span>
                {qualifying ? <LastGrid lapMs={me.entry.lapTimeMs} grid={card.lastGrid} /> : <span className="lc-hint">{tx("lapSetsGrid")}</span>}
              </>
            ) : times === null ? (
              <span className="text-lc-slate">{tx(qualifying ? "timeFailed" : "lapFailed")}</span>
            ) : (
              <>
                <span>{tx(qualifying ? "noTime" : "noLap")}</span>
                <span className="lc-hint">{tx(needsTime ? "noTimeNeeded" : qualifying ? "noTimeBack" : "noLapBehind")}</span>
              </>
            )}
          </span>
          <Button variant="ghost" size="sm" aria-label={qualifying ? tx("boardAria", { series }) : tx("lapsTitle")} onClick={onBoard}>
            {tx("board")}
          </Button>
        </Well>
        {clash ? (
          <p className="m-0 flex items-start gap-2 text-lc-ui-sm leading-snug text-lc-caution">
            <Icon name="warning" className="mt-px" />
            {tx("overlaps", { series: clash.series, time: clock(clash.startsMs) })}
          </p>
        ) : null}
        {/* Each as wide as its words need, and on two lines where a language's don't fit on one */}
        <div className="mt-auto flex flex-wrap gap-2 *:min-w-0 *:flex-auto">
          {!here ? (
            <p className="lc-hint m-0 w-full">{tx("unavailable")}</p>
          ) : joined ? (
            qualify("qualify", variant, "w-full")
          ) : mine ? (
            <>
              {called ? (
                <Button variant={variant} className="w-full" icon={<Icon name="chequered" />} onClick={() => p.onGo(card.index)}>
                  {tx("go")}
                </Button>
              ) : (
                qualify("qualify", variant)
              )}
              <Button variant="secondary" className={called ? "w-full" : undefined} onClick={() => p.onCancel(card.index)}>
                {tx("cancel")}
              </Button>
            </>
          ) : needsTime ? (
            qualify("qualifyToEnter", variant, cx(HALF, "w-full"))
          ) : (
            <>
              <Button variant={variant} className={HALF} icon={<Icon name="chequered" />} disabled={!open} onClick={() => onEnter(bookable)}>
                {tx(clash ? "switch" : "enter")}
              </Button>
              {qualify("qualify", "secondary")}
            </>
          )}
        </div>
      </div>
    </article>
  );
};

const mono = (chunks: React.ReactNode) => <b className="lc-mono font-bold">{chunks}</b>;
const quiet = (chunks: React.ReactNode) => <span className="text-lc-slate">{chunks}</span>;

const Fact: React.FC<{ icon: IconName; children: React.ReactNode }> = ({ icon, children }) => (
  <li className="inline-flex items-center gap-1.5">
    <Icon name={icon} className="text-lc-slate" />
    {children}
  </li>
);

/** Where the player's time would have put them on the race's last grid */
const LastGrid: React.FC<{ lapMs: number; grid: SeriesCardData["lastGrid"] }> = ({ lapMs, grid }) => {
  const tx = useTranslations("hud.openRaces");
  const place = placeOnGrid(lapMs, grid);
  if (place === null || !grid) return <span className="lc-hint">{tx("noLastGrid")}</span>;
  return <span className="lc-hint">{tx("lastGrid", { place: Math.min(place, grid.cars), cars: grid.cars })}</span>;
};

const RaceCardSkeleton: React.FC<{ series: RaceSeriesId }> = ({ series }) => {
  const tx = useTranslations("hud.openRaces");
  return (
    <div role="listitem" aria-label={tx("name", { series })} aria-busy className={cx(CARD, "border-white/9")}>
      <RaceName series={series} />
      <div aria-hidden className={CARD_BODY}>
        <Skeleton shape="line" className="h-5 w-1/2" />
        <Skeleton shape="line" className="w-1/3" />
        <Skeleton shape="line" className="w-3/5" />
        <Skeleton shape="line" className="h-9 w-32" />
        <Skeleton shape="block" className="h-15 w-full" />
        <Skeleton shape="block" className="h-11 w-full" />
      </div>
    </div>
  );
};

const LINK = "text-lc-chalk underline decoration-lc-keyline underline-offset-2 hover:decoration-lc-chalk";

/** The race the player is in the lobby of: its clock, its drivers, its rules, and qualifying or practice for it until the grid forms */
const JoinedRace: React.FC<RacesScreenProps & { now: number; board: SeriesBoard | null }> = ({ now, board, joined, entry, entrants, split, seats, safetyExit, ...p }) => {
  const tx = useTranslations("hud.openRaces");
  const cx2 = useTranslations("hud.racesCard");
  const gx = useTranslations("game.raceControl");
  const storeBuild = useStoreBuild();
  const startsMs = entry.startsMs;
  const racing = startsMs !== null && now >= startsMs;
  const alone = entrants.length <= 1;
  const lengthM = joined ? TRACKS.find((t) => t.id === joined.trackId)?.lengthM : undefined;
  const exitNote = joined && lengthM ? safetyExitNote(safetyExit, (joined.laps * lengthM) / 1000) : null;
  const card = joined?.series && board ? board[joined.series] : null;
  // Its own board: the car and circuit may have changed at midnight since
  const qualifying = card?.qualifying && card.qualifying.id === joined?.combo ? card.qualifying : null;
  const practise = joined && joined.combo === undefined && !racing ? p.onPractise : undefined;
  return (
    <Card
      title={
        startsMs === null || !joined?.series
          ? cx2("region")
          : racing
            ? tx("racing", { series: joined.series })
            : tx.rich("startsIn", { series: joined.series, time: countdownLabel(startsMs, now), b: (chunks) => <span className="lc-mono not-italic">{chunks}</span> })
      }
      description={joined ? `${p.trackName(joined.trackId)} · ${p.carTitle(joined)}${raceStartSuffix(startTypeForClass(vehicleClassOf(joined.vehicle)), " · ")}` : tx("entering")}
      action={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {qualifying && !racing ? (
            <Button variant="primary" icon={<Icon name="time" />} onClick={() => p.onQualify(qualifying)}>
              {tx("qualify")}
            </Button>
          ) : practise ? (
            <Button variant="primary" icon={<Icon name="drive" />} onClick={practise}>
              {cx2("practise")}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={p.onLeave}>
            {tx("leave")}
          </Button>
        </div>
      }
      className="border-white/28"
      bodyClassName="gap-3"
    >
      {joined ? <RaceRulesBadges rules={p.rulesOf(joined)} /> : null}
      {entrants.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={cx2("entrants")}>
          {entrants.map((e) => (
            <li key={e.id}>
              <Badge tone={e.me ? "player" : "neutral"} variant={e.me ? "outline" : "soft"}>
                {e.code} · {e.name}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {seats !== undefined && entrants.length > 0 ? (
        <p className="lc-hint m-0">{(split ?? 1) > 1 ? tx("inSplit", { split: split ?? 1, count: entrants.length, seats }) : tx("places", { count: entrants.length, seats })}</p>
      ) : null}
      {exitNote ? (
        <Well className="flex items-start gap-2 px-3.5 py-2.5">
          <Icon name="warning" className="mt-px text-lc-caution" />
          <span className="flex flex-col gap-0.5 text-lc-ui-sm leading-snug">
            {alone ? null : <span className="font-medium text-lc-caution">{gx("ghostedRace")}</span>}
            <span className="text-lc-slate">{gx("safetyGhostTarget", exitNote)}</span>
          </span>
        </Well>
      ) : null}
      {racing ? null : <p className="lc-hint m-0">{tx(alone ? "waitAlone" : "wait")}</p>}
      {storeBuild ? null : (
        <p className="lc-hint m-0">
          {cx2.rich("donations", {
            link: (chunks) => (
              <a href={withBasePath("/support")} target="_blank" rel="noopener" onClick={() => countSupportPress("waiting-room", "page")} className={LINK}>
                {chunks}
              </a>
            ),
          })}
        </p>
      )}
    </Card>
  );
};
