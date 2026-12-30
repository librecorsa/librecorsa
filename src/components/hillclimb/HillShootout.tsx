"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { carTitle } from "@/components/career/career-ui";
import { useCursorFollowsLayer } from "@/components/career/layer-focus";
import { formatDelta, formatLapTime } from "@/components/hud/hud-format";
import { Button, Card, cx } from "@/components/ui";
import { MedalBadge } from "@/components/ui/Standings";
import { PlayerTag } from "@/components/ui/badges";
import { Icon, Trend } from "@/components/ui/icons";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";
import { PLAYER_ID, playerTurn, runningOrder, shootout, type HillRow, type HillWeekend } from "@/lib/hillclimb/weekend";
import { NoTime, TimingTable, timingRows, type HillWho, type TimingRow } from "./hill-ui";
import { DayStrip } from "./HillPaddock";
import { MulliganButton, NextRun } from "./NextRun";
import type { HillClimbWeekend } from "./useHillClimbWeekend";

/** How long a car takes to each gate and the finish, and the pause before the table takes its time in (ms) */
const STEP_MS = [900, 1100, 1100, 900] as const;
/** At the line, past gate 1, past gate 2, over the finish, in the table */
const STEPS = STEP_MS.length;

/** Runs already seen, by weekend and batch: the screen comes back after every run, and a run is shown once */
const seen = new Map<string, number>();

/**
 * The runs of a shootout one after another: `n` of them are in the table, the next one is `step` gates up the hill.
 * They run up to `until`, and `skip` goes straight there
 */
function useRuns(key: string, from: number, until: number, order: readonly HillRow[], finals: (id: string) => HillRun | null) {
  const [n, setN] = useState(() => Math.min(until, Math.max(from, seen.get(key) ?? 0)));
  const [step, setStep] = useState(0);
  useEffect(() => {
    seen.set(key, n);
  }, [key, n]);
  const run = n < until ? finals(order[n].id) : null;
  const running = n < until;
  // A car that is out goes no further than where it stopped
  const last = run && run.ms === null ? run.splits.filter((x) => x !== null).length + 1 : 3;
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => {
      if (step >= Math.min(last, STEPS - 1)) {
        setStep(0);
        setN((x) => x + 1);
      } else setStep((x) => x + 1);
    }, STEP_MS[step]);
    return () => window.clearTimeout(timer);
  }, [running, step, last, n]);
  const skip = useCallback(() => {
    setStep(0);
    setN(until);
  }, [until]);
  return { n, step, running, run, out: run !== null && runMs(run) === null && step >= last, skip };
}

/** Sunday: one batch's shootout, slowest qualifier first, the player's own run in its turn */
export const HillShootout: React.FC<{
  hill: HillClimbWeekend;
  weekend: HillWeekend;
  entry: number;
  who: (id: string) => HillWho;
  onGoToStart: (entry: number) => void;
  onGarage: () => void;
}> = ({ hill, weekend, entry, who, onGoToStart, onGarage }) => {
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
  const { n, step, running, run, out, skip } = useRuns(`${weekend.id}:${batch}:${ran ? "ran" : "before"}`, from, until, order, finals);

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

  return (
    <div ref={box} className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] short:gap-2">
      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <DayStrip weekend={weekend} />
        {running ? (
          <Card
            title={tx("onTheHill")}
            titleAs="h2"
            action={
              <Button size="md" variant="secondary" icon={<Icon name="skip" />} onClick={skip} data-nav-default="">
                {tx(through && !ran ? "skipToMyRun" : "skipToResult")}
              </Button>
            }
            bodyClassName="flex flex-col gap-3 short:gap-2"
          >
            <OnTheHill key={order[n].id} who={who(order[n].id)} car={order[n].car ? carTitle(order[n].car!) : ""} run={run} step={step} out={out} lead={lead} />
            <p className="lc-hint m-0">{through && !ran ? tx("runsBeforeYou", { count: turn - n }) : tx("runsLeft", { count: order.length - n })}</p>
          </Card>
        ) : done ? (
          <Card title={through ? (mine?.ms ? tx("finishedPlace", { place: mine.place }) : tx("finishedNoTime")) : tx("notThrough")} titleAs="h2" bodyClassName="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              {mine?.ms && mine.place <= 3 ? <MedalBadge place={mine.place as 1 | 2 | 3} size="lg" fresh /> : null}
              <p className="lc-body m-0">
                {!through
                  ? tx("notThroughDetail", { batch: tx(`batch.${batch}`) })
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
    </div>
  );
};

/** The car on the hill: its times come in at the gates, against the leader's there */
const OnTheHill: React.FC<{ who: HillWho; car: string; run: HillRun | null; step: number; out: boolean; lead: HillRow | null }> = ({ who, car, run, step, out, lead }) => {
  const tx = useTranslations("menu.hillClimb");
  const gates: { label: string; ms: number | null; beat: number | null }[] = [
    { label: tx("gate", { n: 1 }), ms: run?.splits[0] ?? null, beat: lead?.run?.splits[0] ?? null },
    { label: tx("gate", { n: 2 }), ms: run?.splits[1] ?? null, beat: lead?.run?.splits[1] ?? null },
    { label: tx("finish"), ms: runMs(run), beat: lead?.ms ?? null },
  ];
  return (
    <div className="lc-arrive flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <span aria-hidden className="h-10 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: who.color }} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-2">
            <span className="lc-h3 truncate">{who.name}</span>
            {who.player ? <PlayerTag size="sm" /> : null}
          </span>
          <span className="lc-hint truncate">{car}</span>
        </span>
        {out && run ? (
          <span className="text-lc-ui font-semibold">
            <NoTime status={run.status} />
          </span>
        ) : null}
      </div>
      <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0" aria-live="polite">
        {gates.map((g, k) => {
          const shown = step > k && g.ms !== null;
          const d = shown && g.beat !== null ? (g.ms! - g.beat) / 1000 : null;
          return (
            <li key={k} className={cx("flex min-w-0 flex-col gap-1 rounded-lc-row border px-3 py-2", shown ? "border-lc-line bg-lc-well" : "border-lc-line/60 bg-lc-well/40")}>
              <span className="lc-hint truncate">{g.label}</span>
              <span className={cx("lc-data text-lc-row-lg leading-tight font-bold", shown ? "text-lc-chalk" : "text-lc-dim")}>{shown ? <bdi>{formatLapTime(g.ms!)}</bdi> : "–"}</span>
              <span className={cx("lc-data flex min-h-4 items-center gap-1 text-lc-caption", d === null ? "text-lc-slate" : d <= 0 ? "text-lc-gain" : "text-lc-loss")}>
                {d !== null ? (
                  <>
                    <Trend direction={d <= 0 ? "up" : "down"} />
                    <bdi>{formatDelta(d)}</bdi>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
