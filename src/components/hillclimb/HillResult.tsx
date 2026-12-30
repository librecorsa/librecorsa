"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { carTitle } from "@/components/career/career-ui";
import { formatLapTime } from "@/components/hud/hud-format";
import { PodiumCard } from "@/components/hud/PodiumBoard";
import { Button, Card, cx, Stagger, Tabs } from "@/components/ui";
import { motionMode } from "@/components/ui/motion";
import { MedalBadge } from "@/components/ui/Standings";
import { PlayerTag } from "@/components/ui/badges";
import { Icon } from "@/components/ui/icons";
import type { HillBatchId } from "@/lib/hillclimb/batches";
import { withWeekend, EMPTY_HILL_SAVE } from "@/lib/hillclimb/hill-save";
import { festivalTally, shootout, type HillWeekend } from "@/lib/hillclimb/weekend";
import type { BoardEntry } from "@/lib/show/podium-board";
import { TimingTable, timingRows, type HillWho } from "./hill-ui";

type View = HillBatchId | "festival";

/** When each place is called up (ms), third to first; the crowd's answer to it (0 to 1) */
const CALLED_MS = { 3: 700, 2: 2000, 1: 3500 } as const;
const CALLED_CHEER = { 3: 0.4, 2: 0.6, 1: 1 } as const;
/** ... and with nothing called: the places just come up, the winner first */
const SHOWN_MS = { 1: 120, 2: 320, 3: 480 } as const;

/** Weekends whose prizes were given out: the screen comes back without the calls */
const given = new Set<string>();

/** The top three of anything on their steps; a place nobody took stays empty. `called`: one by one, third first */
const Podium: React.FC<{ entries: readonly BoardEntry[]; called: boolean }> = ({ entries, called }) => (
  <div className="flex items-end justify-center gap-2 sm:gap-3">
    {[2, 1, 3].map((p, i) => {
      const e = entries.find((x) => x.position === p);
      return e ? <PodiumCard key={p} entry={e} mirror={i === 2} delayMs={(called ? CALLED_MS : SHOWN_MS)[p as 1 | 2 | 3]} /> : <span key={p} aria-hidden className="min-w-0 flex-1" />;
    })}
  </div>
);

const driverOf = (w: HillWho, number: number | null) => {
  const [first, ...rest] = w.name.split(" ");
  return { code: w.code, first: rest.length ? first : "", last: rest.length ? rest.join(" ") : first, number, color: w.color, isPlayer: w.player };
};

/** The weekend is over: each batch's podium, Driver of the Festival's, and what the player takes home */
export const HillResult: React.FC<{ weekend: HillWeekend; who: (id: string) => HillWho; onCue: (what: "chime" | "cheer" | "hush", level?: number) => void; onFinish: () => void }> = ({ weekend, who, onCue, onFinish }) => {
  const tx = useTranslations("menu.hillClimb");
  const festival = weekend.format === "festival";
  const views: View[] = [...(festival ? (["festival"] as const) : []), ...weekend.entries.map((e) => e.batch)];
  const [view, setView] = useState<View>(views[0]);
  const trophies = useMemo(() => withWeekend(EMPTY_HILL_SAVE, weekend).trophies, [weekend]);
  const tally = festival ? festivalTally(weekend) : [];
  const finals = view === "festival" ? [] : shootout(weekend, view);
  const lead = finals.find((r) => r.ms !== null)?.ms ?? null;

  const podium: BoardEntry[] =
    view === "festival"
      ? tally.filter((r) => r.place <= 3 && r.points > 0).map((r) => ({ position: r.place, driver: driverOf(who(r.id), null), gap: { kind: "text", text: tx("points", { count: r.points }) } }))
      : finals
          .filter((r) => r.place <= 3 && r.ms !== null)
          .map((r) => ({ position: r.place, driver: driverOf(who(r.id), null), gap: r.ms === lead ? { kind: "time", s: r.ms! / 1000 } : { kind: "gap", s: (r.ms! - lead!) / 1000 } }));

  // The prizes, once: the loudspeakers, then third, second and the winner, each to the crowd. Any other podium of the
  // weekend looked at ends it
  const [calls] = useState(() => !given.has(weekend.id) && motionMode() === "full");
  const called = calls && view === views[0];
  const steps = podium.map((e) => e.position).join("");
  useEffect(() => {
    given.add(weekend.id);
    if (!called) return;
    onCue("chime");
    const timers = ([3, 2, 1] as const).filter((p) => steps.includes(String(p))).map((p) => window.setTimeout(() => onCue("cheer", CALLED_CHEER[p]), CALLED_MS[p]));
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      onCue("hush");
    };
  }, [called, steps, weekend.id, onCue]);

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] short:gap-2">
      <Card title={view === "festival" ? tx("driverOfFestival") : tx("shootoutOf", { batch: tx(`batch.${view}`) })} titleAs="h2" bodyClassName="flex flex-col gap-4 short:gap-2">
        {views.length > 1 ? (
          <Tabs aria-label={tx("results")} size="sm" tabs={views.map((v) => ({ id: v, label: v === "festival" ? tx("festivalTab") : tx(`batch.${v}`) }))} value={view} onChange={setView} />
        ) : null}
        <Podium key={view} entries={podium} called={called} />
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="primary" size="lg" icon={<Icon name="success" />} onClick={onFinish} data-nav-default="">
            {tx("finishWeekend")}
          </Button>
        </div>
      </Card>

      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <Card title={tx("trophiesWon")}>
          {trophies.length ? (
            <Stagger as="ul" className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
              {trophies.map((t) => (
                <li key={t.id} className="flex items-center gap-3 rounded-lc-row bg-lc-well/80 px-3 py-2">
                  <MedalBadge place={t.place} size="md" fresh />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="lc-row-label truncate">{t.kind === "festival" ? tx("driverOfFestival") : tx(`batch.${t.kind}`)}</span>
                    <span className="lc-hint truncate">
                      <bdi>{t.kind === "festival" ? tx("points", { count: t.points ?? 0 }) : [t.ms !== null ? formatLapTime(t.ms) : null, t.car ? carTitle(t.car) : null].filter(Boolean).join(" · ")}</bdi>
                    </span>
                  </span>
                </li>
              ))}
            </Stagger>
          ) : (
            <p className="lc-body m-0 mt-2">{tx("noTrophies")}</p>
          )}
        </Card>
        {view === "festival" ? (
          <Card title={tx("standings")} description={tx("tallyRule")}>
            <ol className="m-0 mt-2 flex list-none flex-col gap-1 p-0" aria-label={tx("driverOfFestival")}>
              {tally.map((r) => {
                const d = who(r.id);
                return (
                  <li key={r.id} className={cx("flex min-h-11 items-center gap-2.5 rounded-lc-row bg-lc-well/80 px-3", d.player && "inset-ring inset-ring-lc-volt/70")}>
                    <span className="lc-data w-6 shrink-0 text-center text-lc-ui-sm font-bold text-lc-fog">{r.place}</span>
                    <span aria-hidden className="h-6 w-1 shrink-0 rounded-full" style={{ backgroundColor: d.color }} />
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="truncate text-lc-ui font-semibold text-lc-chalk">{d.name}</span>
                      {d.player ? <PlayerTag size="sm" /> : null}
                    </span>
                    <span className="lc-data flex shrink-0 gap-2.5 text-lc-caption text-lc-slate max-sm:hidden">
                      {r.byBatch.map((p, k) => (
                        <span key={k} className="w-4 text-end">
                          {p ?? "–"}
                        </span>
                      ))}
                    </span>
                    <span className="lc-data w-10 shrink-0 text-end text-lc-ui font-bold text-lc-chalk">{r.points}</span>
                  </li>
                );
              })}
            </ol>
          </Card>
        ) : (
          <Card title={tx("standings")}>
            <TimingTable label={tx("shootoutOf", { batch: tx(`batch.${view}`) })} rows={timingRows(finals, who, tx)} className="mt-2" />
          </Card>
        )}
      </div>
    </div>
  );
};
