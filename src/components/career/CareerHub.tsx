"use client";

import React, { useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import {
  CAREER_DISCIPLINES,
  seriesAvailable,
  seriesById,
  seriesContent,
  type CareerContent,
  type CareerDisciplineId,
  type CareerSeries,
} from "@/lib/career/ladder";
import type { CareerRun, SeasonRecord } from "@/lib/career/career-state";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { Button, Card, ConfirmDialog, EmptyState, IconButton, MediaTile, Meter, Modal, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PositionBadge } from "@/components/ui/badges";
import { Icon } from "@/components/ui/icons";
import { CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import type { CareerKeepRacing } from "./career-screen-types";
import { CareerCircuitOutline, SeriesCarThumb, coverCarForRun, format_or, seriesName, trackLabel } from "./career-ui";
import { SeasonArchiveModal } from "./CareerModals";
import { KeepRacingLinks } from "./KeepRacingLinks";
import { disciplineOutline, keepRacingTarget, recordOutcome, runProgress, type CareerHubTabId, type DisciplineOutline } from "./career-view";

/**
 * The career hub: its tabs are data (career-view.ts `CAREER_HUB_TABS`) and each has a panel here, keyed by the tab's
 * id so a new tab (the career leaderboard, see the extension point there) must bring its panel
 */
export const CareerHub: React.FC<{
  tab: CareerHubTabId;
  runs: readonly CareerRun[];
  content: CareerContent;
  playerName: string;
  playerCode: string;
  onOpenRun: (run: CareerRun) => void;
  onStartCareer: (discipline: CareerDisciplineId, seriesId: string) => void;
  onDeleteRun: (id: string) => void;
  onKeepRacing?: (target: CareerKeepRacing) => void;
}> = (props) => {
  const tx = useTranslations("menu.career");
  const [confirmDelete, setConfirmDelete] = useState<CareerRun | null>(null);
  const panels: Record<CareerHubTabId, () => React.ReactNode> = {
    careers: () => <CareersPanel {...props} onDelete={setConfirmDelete} />,
    past: () => <PastPanel {...props} onDelete={setConfirmDelete} />,
  };
  const title = confirmDelete ? runTitle(confirmDelete, tx) : "";
  return (
    <div className="flex min-w-0 flex-col gap-5 short:gap-3" data-nav-zone="career-home">
      {panels[props.tab]()}
      <ConfirmDialog
        open={confirmDelete !== null}
        tone="danger"
        icon={<Icon name="delete" />}
        title={tx("deleteCareerTitle")}
        confirmLabel={tx("deleteConfirm")}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) props.onDeleteRun(confirmDelete.id);
          setConfirmDelete(null);
        }}
      >
        {confirmDelete ? tx("deleteCareerBody", { series: title }) : null}
      </ConfirmDialog>
    </div>
  );
};

type PanelProps = React.ComponentProps<typeof CareerHub> & { onDelete: (run: CareerRun) => void };
type Tx = ReturnType<typeof useTranslations<"menu.career">>;

function runTitle(run: CareerRun, tx: Tx): string {
  const p = runProgress(run);
  return p.series ? seriesName(p.series, tx) : tx(`discipline.${run.discipline}`);
}

// ---- Careers: the active ones, then a start card per discipline

const CareersPanel: React.FC<PanelProps> = ({ runs, content, onOpenRun, onStartCareer, onDelete }) => {
  const tx = useTranslations("menu.career");
  const active = runs.filter((r) => r.status === "active");
  const [picking, setPicking] = useState<DisciplineOutline | null>(null);
  const outlines = useMemo(() => CAREER_DISCIPLINES.map((d) => ({ d, o: disciplineOutline(d, content) })), [content]);

  return (
    <>
      {active.length ? (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="career-hub-active">
          <h2 id="career-hub-active" className="lc-h3 m-0">
            {tx("activeCareers")}
          </h2>
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
            {active.map((run, i) => (
              <ActiveCareerCard key={run.id} run={run} first={i === 0} onOpen={() => onOpenRun(run)} onDelete={() => onDelete(run)} />
            ))}
          </div>
        </section>
      ) : (
        <EmptyState icon={<Icon name="challenge" />}>{tx("hubEmpty")}</EmptyState>
      )}

      <section className="flex min-w-0 flex-col gap-3" aria-labelledby="career-hub-start">
        <h2 id="career-hub-start" className="lc-h3 m-0">
          {tx("startCareer")}
        </h2>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          {outlines.map(({ d, o }, i) => (
            <DisciplineCard key={d} discipline={d} outline={o} content={content} navDefault={active.length === 0 && i === 0} onPick={() => o && setPicking(o)} />
          ))}
        </div>
      </section>

      {picking ? (
        <StarterModal
          outline={picking}
          content={content}
          onClose={() => setPicking(null)}
          onStart={(seriesId) => {
            setPicking(null);
            onStartCareer(picking.discipline, seriesId);
          }}
        />
      ) : null}
    </>
  );
};

const ActiveCareerCard: React.FC<{ run: CareerRun; first: boolean; onOpen: () => void; onDelete: () => void }> = ({ run, first, onOpen, onDelete }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const p = runProgress(run);
  const title = runTitle(run, tx);
  const line =
    p.phase === "preseason"
      ? tx("seasonPreseason", { season: p.season })
      : p.phase === "choosing"
        ? tx("seasonNextSeries", { season: p.season })
        : tx("seasonRound", { season: p.season, round: Math.min(p.rounds, p.raced + 1), total: p.rounds });

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lc-card border border-white/9 bg-lc-carbon/82 p-3.5">
      <div className="flex min-w-0 items-start gap-3">
        <span className="relative block aspect-video w-28 shrink-0 overflow-hidden rounded-lc-nub border border-lc-line bg-lc-well p-1.5 phone:w-24">
          <SeriesCarThumb carId={coverCarForRun(run)} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="min-w-0 text-[16px] leading-tight font-semibold break-words text-lc-chalk">{title}</span>
          {/* The title first; the discipline chip sits with the season line under it (which says pre-season itself) */}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="lc-hint">{line}</span>
            <Badge tone="neutral" size="sm">
              {tx(`discipline.${run.discipline}`)}
            </Badge>
          </span>
        </div>
      </div>
      {p.phase === "racing" || p.phase === "seasonDone" ? (
        <Meter stacked label={tx("promotionProgress", { raced: p.raced, total: p.rounds })} value={p.rounds ? p.raced / p.rounds : 0} detail="" tone="info" />
      ) : null}
      <div className="mt-auto flex items-center justify-between gap-2">
        <span className="flex flex-col">
          <span className="lc-hint">{tx("careerScore")}</span>
          <span className="lc-data text-[18px] text-lc-chalk">{format.number(run.score)}</span>
        </span>
        <span className="flex items-center gap-2">
          <IconButton size="md" variant="ghost" aria-label={tx("deleteCareerNamed", { series: title })} icon={<Icon name="delete" />} onClick={onDelete} />
          <Button
            variant={first ? "primary" : "secondary"}
            size="md"
            icon={<Icon name="next" className="rtl:-scale-x-100" />}
            onClick={onOpen}
            aria-label={tx("continueNamed", { series: title })}
            data-career-run={run.id}
            data-nav-default={first ? "" : undefined}
          >
            {tx("continue")}
          </Button>
        </span>
      </div>
    </div>
  );
};

/** A discipline's start card: the car a career starts in with this build and the one at its top */
const DisciplineCard: React.FC<{
  discipline: CareerDisciplineId;
  outline: DisciplineOutline | null;
  content: CareerContent;
  navDefault?: boolean;
  onPick: () => void;
}> = ({ discipline, outline, content, navDefault, onPick }) => {
  const tx = useTranslations("menu.career");
  const names = (list: readonly CareerSeries[]) => format_or(list.map((s) => seriesName(s, tx)), tx);
  // Several regions of the same series read as the series once, with how many regions it runs in
  const familyNames = (list: readonly CareerSeries[]) => {
    const families = [...new Set(list.map((s) => s.family))];
    const regions = new Set(list.map((s) => s.region).filter(Boolean)).size;
    const text = format_or(families.map((f) => tx(`series.${f}`)), tx);
    return regions > 1 ? tx("disciplineRegions", { series: text, count: regions }) : names(list);
  };
  const disabled = !outline;
  const thumb = (list: readonly CareerSeries[]) => (
    <span className="relative block aspect-video w-full overflow-hidden rounded-lc-nub border border-lc-line bg-lc-well p-1.5">
      <SeriesCarThumb carId={list[0] ? seriesContent(list[0], content).cars[0] : undefined} />
    </span>
  );
  const caption = (label: string, text: string) => (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="lc-lbl text-lc-slate">{label}</span>
      <span className="min-w-0 text-[13px] leading-snug font-semibold text-lc-chalk">{text}</span>
    </span>
  );
  return (
    <button
      type="button"
      data-own-ring=""
      data-nav-default={navDefault ? "" : undefined}
      aria-disabled={disabled || undefined}
      onPointerEnter={focusOnHover}
      onClick={() => {
        if (!disabled) onPick();
      }}
      className={cx(
        "group flex min-h-11 min-w-0 flex-col gap-3 rounded-lc-card border-[1.5px] p-4 text-start",
        MOTION,
        IDLE_TILE,
        disabled ? "cursor-not-allowed opacity-60" : cx("cursor-pointer", CURSOR_TILE),
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-[18px] leading-tight font-semibold text-lc-chalk">{tx(`discipline.${discipline}`)}</span>
        {disabled ? (
          <Badge tone="neutral" size="sm" icon="locked">
            {tx("notInThisVersion")}
          </Badge>
        ) : (
          <Icon name="next" size="sm" className="shrink-0 text-lc-slate group-hover:text-lc-chalk group-focus:text-lc-chalk rtl:-scale-x-100" />
        )}
      </span>
      {outline ? (
        <>
          <span className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
            {thumb(outline.starters)}
            <Icon name="next" size="sm" className="shrink-0 text-lc-dim rtl:-scale-x-100" />
            {thumb(outline.top)}
            <span className="self-start">{caption(tx("disciplineStarts"), familyNames(outline.starters))}</span>
            <span aria-hidden />
            <span className="self-start">{caption(tx("disciplineTops"), names(outline.top))}</span>
          </span>
          <span className="lc-hint mt-auto">{tx("disciplineSteps", { count: outline.steps })}</span>
        </>
      ) : (
        <span className="lc-hint mt-auto">{tx("disciplineUnavailable")}</span>
      )}
    </button>
  );
};

/** The starting series of a discipline in this build (one per region where it has several) */
const StarterModal: React.FC<{
  outline: DisciplineOutline;
  content: CareerContent;
  onClose: () => void;
  onStart: (seriesId: string) => void;
}> = ({ outline, content, onClose, onStart }) => {
  const tx = useTranslations("menu.career");
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={tx("starterTitle", { discipline: tx(`discipline.${outline.discipline}`) })}
    >
      <div role="group" aria-label={tx("chooseStartingSeries")} className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {outline.starters.map((series, i) => {
          const available = seriesAvailable(series, content);
          const sc = seriesContent(series, content);
          const lead = sc.calendar[0] ?? series.calendar[0];
          const circuits = Array.from(new Set(sc.calendar.slice(0, 4).map((id) => trackLabel(id).name)))
            .slice(0, 3)
            .join(", ");
          return (
            <MediaTile
              key={series.id}
              navDefault={i === 0}
              disabled={!available}
              media={
                <span className="relative block size-full">
                  <SeriesCarThumb carId={sc.cars[0]} />
                  {lead ? (
                    <span aria-hidden className="pointer-events-none absolute end-2 bottom-2 flex items-center justify-center rounded-lc-nub border border-white/10 bg-lc-void/75 px-2 py-1 backdrop-blur-xs">
                      <CareerCircuitOutline trackId={lead} className="h-10 w-16" strokeClassName="stroke-lc-chalk/90" />
                    </span>
                  ) : null}
                </span>
              }
              title={seriesName(series, tx)}
              meta={tx("starterCircuitsMeta", { circuits, rounds: sc.calendar.length })}
              overlay={
                series.region ? (
                  <Badge tone="neutral" variant="solid" size="sm">
                    {tx(`region.${series.region}`)}
                  </Badge>
                ) : null
              }
              badges={
                <>
                  <Badge tone="good" size="sm" icon="race">
                    {tx("topN", { place: series.promoteTop })}
                  </Badge>
                  <Badge tone="neutral" size="sm">
                    {tx("carsCount", { count: series.grid })}
                  </Badge>
                </>
              }
              onSelect={() => onStart(series.id)}
            />
          );
        })}
      </div>
    </Modal>
  );
};

// ---- Past careers: complete and over, every season open

const PastPanel: React.FC<PanelProps> = ({ runs, content, playerName, playerCode, onOpenRun, onDelete, onKeepRacing }) => {
  const tx = useTranslations("menu.career");
  const past = runs.filter((r) => r.status !== "active");
  const [inspecting, setInspecting] = useState<{ run: CareerRun; record: SeasonRecord; season: number } | null>(null);
  if (!past.length) return <EmptyState icon={<Icon name="challenge" />}>{tx("pastEmpty")}</EmptyState>;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {past.map((run, i) => (
        <PastCareerCard
          key={run.id}
          run={run}
          content={content}
          navDefault={i === 0}
          onOpen={() => onOpenRun(run)}
          onDelete={() => onDelete(run)}
          onSeason={(record, season) => setInspecting({ run, record, season })}
          onKeepRacing={onKeepRacing}
        />
      ))}
      {inspecting ? (
        <SeasonArchiveModal
          record={inspecting.record}
          seasonNumber={inspecting.season}
          run={inspecting.run}
          playerName={playerName}
          playerCode={playerCode}
          onClose={() => setInspecting(null)}
        />
      ) : null}
    </div>
  );
};

const PastCareerCard: React.FC<{
  run: CareerRun;
  content: CareerContent;
  navDefault?: boolean;
  onOpen: () => void;
  onDelete: () => void;
  onSeason: (record: SeasonRecord, season: number) => void;
  onKeepRacing?: (target: CareerKeepRacing) => void;
}> = ({ run, content, navDefault, onOpen, onDelete, onSeason, onKeepRacing }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const complete = run.status === "complete";
  const title = runTitle(run, tx);
  const target = useMemo(() => keepRacingTarget(run, content), [run, content]);
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{tx(`discipline.${run.discipline}`)}</span>
          <Badge tone={complete ? "best" : "bad"} size="sm" icon={complete ? "challenge" : "error"}>
            {complete ? tx("statusComplete") : tx("statusOver")}
          </Badge>
        </span>
      }
      description={tx("pastCareerLine", { series: title, seasons: run.history.length })}
      action={
        <span className="flex items-center gap-2">
          <span className="flex flex-col items-end">
            <span className="lc-hint">{tx("careerScore")}</span>
            <span className="lc-data text-[18px] text-lc-chalk">{format.number(run.score)}</span>
          </span>
        </span>
      }
      bodyClassName="flex flex-col gap-2.5"
    >
      <div className="flex flex-col gap-1.5" role="list" aria-label={tx("pastSeasonsLabel")}>
        {run.history.map((record, i) => (
          <button
            key={`${record.seriesId}-${record.endedAt}-${i}`}
            role="listitem"
            type="button"
            data-own-ring=""
            data-nav-default={navDefault && i === 0 ? "" : undefined}
            onPointerEnter={focusOnHover}
            onClick={() => onSeason(record, i + 1)}
            className={cx("group flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lc-row border-[1.5px] px-3 py-2 text-start", MOTION, IDLE_TILE, CURSOR_TILE)}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="lc-mono w-8 shrink-0 text-[12px] font-bold text-lc-slate">{tx("seasonTag", { season: i + 1 })}</span>
              <PositionBadge position={record.position} size="sm" />
              <span className="min-w-0 truncate text-[14px] font-semibold text-lc-chalk">{seriesLabel(record, tx)}</span>
              <span className="lc-hint shrink-0 phone:hidden">{tx(`seasonOutcome.${recordOutcome(record)}`)}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span className="lc-data text-[13px] text-lc-fog">{format.number(record.score)}</span>
              <Icon name="next" size="xs" className="text-lc-slate group-hover:text-lc-chalk group-focus:text-lc-chalk rtl:-scale-x-100" />
            </span>
          </button>
        ))}
      </div>
      <KeepRacingLinks target={target} onKeepRacing={onKeepRacing} />
      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="secondary" size="md" icon={<Icon name="next" className="rtl:-scale-x-100" />} onClick={onOpen}>
          {tx("openCareer")}
        </Button>
        <Button variant="ghost" size="md" icon={<Icon name="delete" />} onClick={onDelete}>
          {tx("deleteCareer")}
        </Button>
      </div>
    </Card>
  );
};

function seriesLabel(record: SeasonRecord, tx: Tx): string {
  const series = seriesById(record.seriesId);
  return series ? seriesName(series, tx) : record.seriesId;
}
