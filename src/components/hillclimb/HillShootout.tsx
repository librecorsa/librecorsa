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
import { hillFilmShown } from "@/lib/hillclimb/hill-film";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";
import { PLAYER_ID, playerTurn, runningOrder, SHOOTOUT_ENTRIES, shootout, type HillRow, type HillWeekend } from "@/lib/hillclimb/weekend";
import { TimingTable, timingRows, type HillWho, type TimingRow } from "./hill-ui";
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

/** Runs already seen, by weekend and batch: the screen comes back after every run, and a run is shown once */
const seen = new Map<string, number>();

/** The run on the hill: the plate over the picture, the run itself, the plate coming back */
type Stage = "hold" | "run" | "leave";

const noFilm = () => null;

/**
 * The runs of a shootout one after another: `n` of them are in the table, the next one is `step` gates up the hill. They
 * go up to `until`. A run with a film goes at the film's pace, one without by itself
 */
function useRuns(key: string, from: number, until: number, order: readonly HillRow[], finals: (id: string) => HillRun | null, film: (row: HillRow, run: HillRun) => boolean, endFilm: () => void) {
  const [n, setN] = useState(() => Math.min(until, Math.max(from, seen.get(key) ?? 0)));
  const [stage, setStage] = useState<Stage>("hold");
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
  useEffect(() => {
    if (!row || !run) return endFilm();
    setAsked(filmRef.current(row, run) ? row.id : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id, endFilm]);
  useEffect(() => endFilm, [endFilm]);
  const shown = useSyncExternalStore(hillFilmShown.subscribe, hillFilmShown.get, noFilm);
  const reel = row && asked === row.id && shown?.id === row.id && shown.state !== "none" ? shown : null;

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
    if (stage === "leave")
      return go(PLATE_MS, () => {
        setTimed(0);
        setStage("hold");
        setN((x) => x + 1);
      });
    if (over) return go(DWELL_MS, () => setStage("leave"));
    if (reel) return;
    return go(STEP_MS[Math.min(timed, STEP_MS.length - 1)], () => setTimed((x) => x + 1));
  }, [running, stage, waiting, hillLoads, reel !== null, over, timed, n]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = useCallback(() => setStage("leave"), []);
  const skip = useCallback(() => {
    setTimed(0);
    setStage("hold");
    setN(until);
  }, [until]);
  return { n, step, running, run, out: run !== null && runMs(run) === null && over, filmed: reel !== null && !waiting, covered: running && stage !== "run", hillLoads: running && hillLoads, next, skip };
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
  const e = weekend.entries[entry];
  const batch = e.batch;
  const order = useMemo(() => runningOrder(weekend, batch), [weekend, batch]);
  const turn = playerTurn(weekend, batch);
  const through = turn >= 0;
  const ran = e.final !== null;
  // The player's own run was driven, not watched: the table opens with it in
  const from = ran ? turn + 1 : 0;
  const until = through && !ran ? turn : order.length;
  const finals = useCallback(
    (id: string): HillRun | null => (id === PLAYER_ID ? e.final : (weekend.rivals[batch].find((r) => r.id === id)?.final ?? null)),
    [weekend, batch, e.final],
  );
  const { film: startFilm, readyFilms } = hill;
  const film = useCallback(
    (row: HillRow, run: HillRun): boolean => {
      if (!row.car) return false;
      const w = who(row.id);
      // The place it takes among those already home: the lead brings the hill to its feet
      const ms = runMs(run);
      const at = order.indexOf(row);
      const home = shootout(weekend, batch, at).filter((r) => r.ms !== null);
      const ahead = home.filter((r) => ms !== null && r.ms! < ms).length;
      return startFilm({
        id: row.id,
        code: w.code,
        color: w.color,
        car: row.car,
        run,
        applause: ms === null ? 0 : ahead === 0 ? 1 : ahead < 3 ? 0.7 : 0.45,
        // The run right before the player's is seen from start to finish
        whole: through && !ran && at === turn - 1,
        lead: home.length ? { ms: home[0].ms!, splits: home[0].run?.splits ?? [] } : null,
      });
    },
    [startFilm, who, weekend, batch, order, through, ran, turn],
  );
  const endFilm = useCallback(() => void startFilm(null), [startFilm]);
  const { n, step, running, run, out, filmed, covered, hillLoads, next, skip } = useRuns(`${weekend.id}:${batch}:${ran ? "ran" : "before"}`, from, until, order, finals, film, endFilm);
  // The next car's model comes in while this one runs
  useEffect(() => {
    const row = running ? order[n + 1] : undefined;
    if (!row?.car || n + 1 >= until) return;
    const w = who(row.id);
    readyFilms([{ id: row.id, code: w.code, color: w.color, car: row.car }]);
  }, [running, n, until, order, who, readyFilms]);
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
  const lead = table.find((r) => r.ms !== null) ?? null;
  const rows: TimingRow[] = [
    ...timingRows(table, who, tx),
    // Still to go, in the order they go, with the time they qualified on
    ...order.slice(n).map((r, k) => ({ id: r.id, who: who(r.id), detail: r.car ? carTitle(r.car) : "", place: null, ms: r.ms, gapMs: null, waiting: true, live: running && k === 0, regular: r.regular })),
  ];
  const mine = table.find((r) => r.id === PLAYER_ID) ?? null;
  const last = weekend.entries.every((x, i) => i === entry || x.closed);
  const done = !running && (ran || !through);
  // The cars before the player, the player's run, the result: the cursor goes on to each one's button
  const box = useRef<HTMLDivElement | null>(null);
  useCursorFollowsLayer(box, running ? "watching" : done ? "done" : "run");

  const gates = [hill.gateNames[0] ?? tx("gate", { n: 1 }), hill.gateNames[1] ?? tx("gate", { n: 2 }), tx("finish")];
  const runner = running ? { who: who(order[n].id), car: order[n].car ? carTitle(order[n].car!) : "" } : null;
  const plate = <HillPlate cover={covered} next={runner} opening={n === 0 ? tx("air.firstUp") : null} note={hillLoads ? tx("air.hillLoads") : null} />;
  if (runner) {
    const ms = runMs(run);
    const quickest = (at: (r: HillRow) => number | null): number | null => {
      const all = table.map(at).filter((x): x is number => x !== null);
      return all.length ? Math.min(...all) : null;
    };
    return (
      <div ref={box} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <HillBroadcast
          title={tx("shootout")}
          batch={tx(`batch.${batch}`)}
          count={tx("runsDone", { done: n + 1, of: order.length })}
          rows={rows}
          runner={{ ...runner, run, step, out, filmed, place: ms === null ? null : 1 + table.filter((r) => r.ms !== null && r.ms < ms).length }}
          gates={gates}
          lead={lead ? { name: who(lead.id).name, ms: lead.ms! } : null}
          best={[quickest((r) => r.run?.splits[0] ?? null), quickest((r) => r.run?.splits[1] ?? null), quickest((r) => r.ms)]}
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
