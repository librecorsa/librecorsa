"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { carTitle } from "@/components/career/career-ui";
import { useCursorFollowsLayer } from "@/components/career/layer-focus";
import { HillBroadcast, HillPlate, PLATE_MS } from "@/components/hud/HillBroadcast";
import { formatLapTime } from "@/components/hud/hud-format";
import { Button, Card } from "@/components/ui";
import { MedalBadge } from "@/components/ui/Standings";
import { Icon } from "@/components/ui/icons";
import { hillFilmShown, leaderSpotShown } from "@/lib/hillclimb/hill-film";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";
import { airRunOf } from "@/lib/hillclimb/run-card";
import { PLAYER_ID, playerTurn, runningOrder, SHOOTOUT_ENTRIES, shootout, type HillRow, type HillWeekend } from "@/lib/hillclimb/weekend";
import type { DriverMood } from "@/lib/render/standing-driver";
import { TimingTable, type HillWho } from "./hill-ui";
import { leaderAir, shootoutAir, shootoutRows } from "./shootout-air";
import { DayStrip } from "./HillPaddock";
import { MulliganButton, NextRun } from "./NextRun";
import type { HillClimbWeekend } from "./useHillClimbWeekend";

/** Without a film: how long a car takes to each gate and the finish (ms) */
const STEP_MS = [900, 1100, 1100] as const;
/** A run stays up this long once it is over, on film and without one (ms) */
const DWELL_MS = 1400;
/** The plate holds at least this long (ms), and waits this long at most for the film behind it */
const PLATE_HOLD_MS = 1100;
const PLATE_WAIT_MS = 2600;

/** The leader's spot holds this long as each comes (ms), and is waited for this long at most: the opening one longer,
 *  as the player's car may still load */
const SPOT_MS: Record<DriverMood, number> = { waits: 3600, holds: 3400, falls: 4200, wins: 5000 };
const SPOT_WAIT_MS = 2600;
const CARD_WAIT_MS = 15000;

/** Runs already seen, by weekend and batch: the screen comes back after every run, and a run is shown once */
const seen = new Map<string, number>();

/**
 * The run on the hill: the plate over the picture, the run itself, the leader's spot after it, the plate coming back.
 * Where the player has just taken the lead it all opens on them: the plate with their name ("card"), their spot
 * ("first"), then the plate for the next car ("turn")
 */
type Stage = "card" | "first" | "turn" | "hold" | "run" | "spot" | "leave";

const noFilm = () => null;
const noSpot = () => false;

interface Runs {
  key: string;
  /** The runs go from here up to there */
  from: number;
  until: number;
  order: readonly HillRow[];
  finals(id: string): HillRun | null;
  film(row: HillRow, run: HillRun): boolean;
  endFilm(): void;
  /** The player's time leads with this many cars home */
  leads(home: number): boolean;
  spot(mood: DriverMood | null): boolean;
}

/**
 * The runs of a shootout one after another: `n` of them are in the table, the next one is `step` gates up the hill. A
 * run with a film goes at the film's pace, one without by itself
 */
function useRuns({ key, from, until, order, finals, film, endFilm, leads, spot }: Runs) {
  const [n, setN] = useState(() => Math.min(until, Math.max(from, seen.get(key) ?? 0)));
  const [stage, setStage] = useState<Stage>(() => (n === from && n < until && leads(n) ? "card" : "hold"));
  const [mood, setMood] = useState<DriverMood | null>(stage === "card" ? "waits" : null);
  const [timed, setTimed] = useState(0);
  useEffect(() => {
    seen.set(key, n);
  }, [key, n]);
  const running = n < until;
  const row = running ? order[n] : null;
  const run = row ? finals(row.id) : null;

  // Its film is asked for as the plate comes over
  const filmRef = useRef(film);
  filmRef.current = film;
  const [asked, setAsked] = useState<string | null>(null);
  const opening = stage === "card" || stage === "first" || stage === "turn";
  useEffect(() => {
    if (opening) return;
    if (!row || !run) return endFilm();
    setAsked(filmRef.current(row, run) ? row.id : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id, opening, endFilm]);
  useEffect(() => endFilm, [endFilm]);
  const shown = useSyncExternalStore(hillFilmShown.subscribe, hillFilmShown.get, noFilm);
  const reel = row && asked === row.id && shown?.id === row.id && shown.state !== "none" ? shown : null;

  // The player beside their car, in place of the film
  const spotRef = useRef(spot);
  spotRef.current = spot;
  const [spotAsked, setSpotAsked] = useState(true);
  useEffect(() => {
    if (mood !== null) setSpotAsked(spotRef.current(mood));
    else spotRef.current(null);
  }, [mood, n]);
  useEffect(() => () => void spotRef.current(null), []);
  const spotOn = useSyncExternalStore(leaderSpotShown.subscribe, leaderSpotShown.get, noSpot);

  // A car that is out goes no further than where it stopped
  const last = run && run.ms === null ? run.splits.filter((x) => x !== null).length : 3;
  const hillLoads = reel?.state === "hill";
  const waiting = hillLoads || reel?.state === "loading";
  const step = reel ? (waiting ? 0 : reel.passed) : Math.min(timed, last);
  const over = reel ? reel.state === "over" : timed > last || (timed === last && last === 3);

  useEffect(() => {
    if (!running) return;
    const go = (ms: number, then: () => void) => {
      const timer = window.setTimeout(then, ms);
      return () => window.clearTimeout(timer);
    };
    // (the hill still loads: the plate stays till it is there to be seen)
    if (stage === "hold" && hillLoads) return;
    if (stage === "hold") return go(waiting ? PLATE_WAIT_MS : reel ? 0 : PLATE_HOLD_MS, () => setStage("run"));
    // (no spot to be had: on with the runs)
    if (stage === "card") return go(!spotAsked ? 0 : spotOn ? PLATE_HOLD_MS : CARD_WAIT_MS, () => (spotOn ? setStage("first") : (setMood(null), setStage("hold"))));
    if (stage === "first") return go(SPOT_MS.waits, () => setStage("turn"));
    if (stage === "spot") return go(!spotAsked ? 0 : spotOn ? SPOT_MS[mood ?? "waits"] : SPOT_WAIT_MS, () => setStage("leave"));
    if (stage === "turn" || stage === "leave")
      return go(PLATE_MS, () => {
        setTimed(0);
        setMood(null);
        setStage("hold");
        if (stage === "leave") setN((x) => x + 1);
      });
    if (over)
      return go(DWELL_MS, () => {
        // A time that led going into this run: how its driver takes what the run did to it (the film has shown the run)
        if (!reel || !leads(n)) return setStage("leave");
        setMood(!leads(n + 1) ? "falls" : n + 1 < order.length ? "holds" : "wins");
        setStage("spot");
      });
    if (reel) return;
    return go(STEP_MS[Math.min(timed, STEP_MS.length - 1)], () => setTimed((x) => x + 1));
  }, [running, stage, waiting, hillLoads, reel !== null, over, timed, n, spotAsked, spotOn, mood]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = useCallback(() => setStage((s) => (s === "card" || s === "first" || s === "turn" ? "turn" : "leave")), []);
  const skip = useCallback(() => {
    setTimed(0);
    setMood(null);
    setStage("hold");
    setN(until);
  }, [until]);
  return {
    n,
    step,
    running,
    run,
    out: run !== null && runMs(run) === null && over,
    filmed: reel !== null && !waiting,
    covered: running && stage !== "run" && stage !== "first" && stage !== "spot",
    hillLoads: running && hillLoads,
    /** The leader's spot is up, or on its way: the cars home as it sees them, and how the player takes it */
    leader: running && mood !== null ? { mood, home: opening ? n : n + 1 } : null,
    /** The plate is on its way to the car after this one */
    leaving: stage === "leave",
    card: stage === "card",
    next,
    skip,
  };
}

/** Sunday: one batch's shootout, slowest qualifier first, the player's own run in its turn */
export const HillShootout: React.FC<{
  hill: HillClimbWeekend;
  weekend: HillWeekend;
  entry: number;
  who: (id: string) => HillWho;
  onGoToStart: (entry: number) => void;
  onGarage: () => void;
  /** The runs are on: the picture is theirs, the rest of the screen steps aside */
  onAir: (on: boolean) => void;
}> = ({ hill, weekend, entry, who, onGoToStart, onGarage, onAir }) => {
  const tx = useTranslations("menu.hillClimb");
  const th = useTranslations("hud.hillRun");
  const e = weekend.entries[entry];
  const batch = e.batch;
  const order = useMemo(() => runningOrder(weekend, batch), [weekend, batch]);
  const turn = playerTurn(weekend, batch);
  const through = turn >= 0;
  const ran = e.final !== null;
  // The car right before the player goes off in front of them, at the start: its run is seen there, not here
  const ahead = through && !ran ? hill.aheadOf(weekend, entry) : null;
  // The player's own run was driven, not watched: the table opens with it in (and the runs seen on the way to it)
  const from = ran ? turn + 1 : through && hill.queueSeen(weekend, entry) ? turn : 0;
  const until = through && !ran ? turn - (ahead ? 1 : 0) : order.length;
  const finals = useCallback(
    (id: string): HillRun | null => (id === PLAYER_ID ? e.final : (weekend.rivals[batch].find((r) => r.id === id)?.final ?? null)),
    [weekend, batch, e.final],
  );
  const { film: startFilm, readyFilms } = hill;
  const film = useCallback(
    (row: HillRow, run: HillRun): boolean => {
      if (!row.car) return false;
      const w = who(row.id);
      const ms = runMs(run);
      const air = airRunOf(weekend, batch, row.id);
      return air !== null && startFilm({ id: row.id, code: w.code, color: w.color, car: row.car, ...air, run });
    },
    [startFilm, who, weekend, batch],
  );
  const endFilm = useCallback(() => void startFilm(null), [startFilm]);
  const leads = useCallback(
    (home: number): boolean => {
      const first = shootout(weekend, batch, home)[0];
      return first?.id === PLAYER_ID && first.ms !== null;
    },
    [weekend, batch],
  );
  const { spot: showSpot } = hill;
  const spot = useCallback((mood: DriverMood | null) => showSpot(mood, e.car), [showSpot, e.car]);
  const { n, step, running, run, out, filmed, covered, hillLoads, leader, leaving, card, next, skip } = useRuns({
    key: `${weekend.id}:${batch}:${ran ? "ran" : "before"}`,
    from,
    until,
    order,
    finals,
    film,
    endFilm,
    leads,
    spot,
  });
  // The next car's model comes in while this one runs, the car ahead of the player at the start among them
  useEffect(() => {
    const row = running ? order[n + 1] : undefined;
    if (!row?.car || (n + 1 >= until && !ahead)) return;
    const w = who(row.id);
    readyFilms([{ id: row.id, code: w.code, color: w.color, car: row.car }]);
  }, [running, n, until, order, who, readyFilms, ahead]);
  // The loudspeakers call the first car up; without its film a car home is cheered over the screen
  const { cue } = hill;
  const opens = running && n === from;
  useEffect(() => {
    if (opens) cue("chime");
  }, [opens, cue]);
  const homeMs = running && !filmed && step >= 3 ? runMs(run) : null;
  useEffect(() => {
    if (homeMs !== null) cue("cheer", 0.6);
  }, [homeMs, cue]);
  useLayoutEffect(() => {
    onAir(running);
    return () => onAir(false);
  }, [running, onAir]);

  const table = shootout(weekend, batch, n);
  const rows = shootoutRows({ table, order, n, running, who, tx });
  const mine = table.find((r) => r.id === PLAYER_ID) ?? null;
  const last = weekend.entries.every((x, i) => i === entry || x.closed);
  const done = !running && (ran || !through);
  // The cars before the player, the player's run, the result: the cursor goes on to each one's button
  const box = useRef<HTMLDivElement | null>(null);
  useCursorFollowsLayer(box, running ? "watching" : done ? "done" : "run");

  const onPlate = (row: HillRow | undefined) => (row ? { who: who(row.id), car: row.car ? carTitle(row.car) : "" } : null);
  const plate = (
    <HillPlate
      cover={covered}
      next={!running ? null : card ? onPlate(order[turn]) : onPlate(order.slice(0, until)[leaving ? n + 1 : n])}
      opening={card ? th("placeSoFar", { place: 1 }) : n === 0 && !leaving ? tx("air.firstUp") : null}
      note={hillLoads ? tx("air.hillLoads") : null}
    />
  );
  if (running) {
    const air = leader
      ? leaderAir({ weekend, batch, order, n: leader.home, mood: leader.mood, who, tx })
      : shootoutAir({ weekend, batch, order, n, run, step, out, filmed, gateNames: hill.gateNames, who, tx });
    return (
      <div ref={box} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <HillBroadcast
          {...air}
          skipLabel={tx(through && !ran ? "skipToMyRun" : "skipToResult")}
          covered={covered}
          onNext={next}
          onSkip={skip}
        />
        {plate}
      </div>
    );
  }

  return (
    <div ref={box} className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] short:gap-2">
      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <DayStrip weekend={weekend} />
        {done ? (
          <Card title={through ? (mine?.ms ? tx("finishedPlace", { place: mine.place }) : tx("finishedNoTime")) : tx("notThrough")} titleAs="h2" bodyClassName="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              {mine?.ms && mine.place <= 3 ? <MedalBadge place={mine.place as 1 | 2 | 3} size="lg" fresh /> : null}
              <p className="lc-body m-0">
                {!through
                  ? tx("notThroughDetail", { batch: tx(`batch.${batch}`), count: SHOOTOUT_ENTRIES })
                  : mine?.ms
                    ? tx(mine.place <= 3 ? "trophyWon" : "noTrophy", { batch: tx(`batch.${batch}`), time: formatLapTime(mine.ms) })
                    : tx("finishedNoTimeDetail")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="primary" size="lg" icon={<Icon name={last ? "podium" : "next"} />} disabled={!hill.ready} onClick={() => hill.closeBatch(entry)} data-nav-default="">
                {tx(last ? "toPodium" : "nextBatch")}
              </Button>
              <MulliganButton hill={hill} weekend={weekend} entry={entry} />
            </div>
          </Card>
        ) : (
          <NextRun hill={hill} weekend={weekend} entry={entry} who={who} onGoToStart={onGoToStart} onGarage={onGarage} />
        )}
      </div>
      <Card title={tx("shootoutOf", { batch: tx(`batch.${batch}`) })} description={tx("shootoutRule")}>
        <TimingTable label={tx("shootoutOf", { batch: tx(`batch.${batch}`) })} rows={rows} className="mt-2" />
      </Card>
      {plate}
    </div>
  );
};
