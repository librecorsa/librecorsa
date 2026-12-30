"use client";

/**
 * A hill climb weekend's run on the HUD, in the top-centre column: the marshal's lights at the line, a strip with the
 * time to beat along the hill as it is driven, and the finish card with what the run was worth.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl/react";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { formatDelta, formatDeltaFit, formatLapTime, HUD_GLASS } from "@/components/hud/hud-format";
import { Button, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { DeltaBadge } from "@/components/ui/badges";
import { HillQueueHud } from "@/components/hud/HillQueueHud";
import { playLineCue } from "@/lib/audio/hud-cues";
import { Icon, Trend } from "@/components/ui/icons";
import { SHOOTOUT_ENTRIES } from "@/lib/hillclimb/rivals";
import { runMs } from "@/lib/hillclimb/pace";
import { useUiPortalRoot } from "@/lib/display/ui-frame";
import { soloLightsShown, soloRunAt, type SoloRunLost } from "@/lib/sim/solo-run";
import { useWho } from "@/components/hillclimb/hill-ui";
import type { HillCardView, HillClimbWeekend, HillRunView } from "@/components/hillclimb/useHillClimbWeekend";

/** A gate's time stays up this long (ms) */
const GATE_HOLD_MS = 3500;
/** The running gap is read, not watched: ten times a second (ms) */
const GAP_EVERY_MS = 100;
/** The finish card leaves for the paddock by itself this long after the car has stopped (s) */
const LEAVE_AFTER_S = 9;

export const HillRunHud: React.FC<{ hill: HillClimbWeekend; playerName: string; playerCode: string; paused: boolean }> = ({ hill, playerName, playerCode, paused }) => {
  const who = useWho(hill.weekend, playerName, playerCode);
  const view = hill.view;
  if (!view) return null;
  if (hill.queue && hill.weekend) return <HillQueueHud hill={hill} weekend={hill.weekend} queue={hill.queue} who={who} paused={paused} />;
  const rival = view.target?.driver ? who(view.target.driver).name : null;
  return (
    <div className="flex flex-col items-center gap-2">
      <MarshalLights />
      {hill.card ? <FinishCard hill={hill} card={hill.card} view={view} rival={rival} paused={paused} /> : <RunStrip view={view} rival={rival} />}
    </div>
  );
};

const noLights = () => null;

/** The marshal's hold, then 3, 2, 1 and the green light, from the run's own clock (it draws only as the count changes) */
function MarshalLights() {
  const tx = useTranslations("hud.hillRun");
  const lights = useSyncExternalStore(soloLightsShown.subscribe, soloLightsShown.get, noLights);
  if (lights === null) return null;
  const staged = lights === "staged";
  const go = lights === 0;
  return (
    <div role="status" aria-live="assertive" aria-label={staged ? tx("staged") : go ? tx("goLabel") : tx("countLabel", { count: lights })} className={cx("flex items-center gap-3 rounded-lc-row px-5 py-2 short:gap-2 short:px-4 short:py-1", HUD_GLASS)}>
      <span aria-hidden className="flex gap-1.5">
        {[3, 2, 1].map((n) => {
          const lit = go || (!staged && lights <= n);
          return (
            <span
              key={n}
              className={cx("block size-3.5 rounded-full short:size-2.5", lit ? (go ? "bg-lc-gain" : "bg-lc-loss") : "bg-lc-titanium inset-ring inset-ring-lc-keyline")}
            />
          );
        })}
      </span>
      {staged ? (
        <span aria-hidden className="lc-title text-[17px] leading-none short:text-[14px]">
          {tx("staged")}
        </span>
      ) : (
        <span key={String(lights)} aria-hidden className={cx("lc-data text-[34px] leading-none font-bold uppercase short:text-[22px]", go ? "text-lc-gain" : "text-lc-chalk")}>
          {go ? tx("go") : lights}
        </span>
      )}
    </div>
  );
}

/** The hill as it climbs, start line to finish line, as a polyline of the strip's 100 × 24 box */
function useHillLine(heights: readonly number[]): string {
  return useMemo(() => {
    const lo = Math.min(...heights);
    const span = Math.max(1, Math.max(...heights) - lo);
    return heights.map((y, i) => `${((100 * i) / (heights.length - 1)).toFixed(1)},${(21 - (18 * (y - lo)) / span).toFixed(1)}`).join(" ");
  }, [heights]);
}

interface GatePassed {
  gate: 0 | 1;
  ms: number;
  deltaMs: number | null;
  place: number | null;
}

const RunStrip: React.FC<{ view: HillRunView; rival: string | null }> = ({ view, rival }) => {
  const tx = useTranslations("hud.hillRun");
  const line = useHillLine(view.heights);
  const [passed, setPassed] = useState<GatePassed | null>(null);
  const [phase, setPhase] = useState<"staged" | "running">("staged");
  const [lost, setLost] = useState<SoloRunLost | null>(null);
  const climbed = useRef<SVGRectElement | null>(null);
  const gap = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let raf = 0;
    let gates = 0;
    let holdUntil = 0;
    let gapAt = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const run = soloRunAt;
      const away = run.running || run.s > view.finishS;
      setPhase(away ? "running" : "staged");
      setLost(run.lost);
      climbed.current?.setAttribute("width", String(100 * Math.min(1, Math.max(0, run.s / view.finishS))));
      if (!away) {
        gates = 0;
        return;
      }
      const k = gates as 0 | 1;
      if (gates < 2 && run.s >= view.gates[k] && run.sectorsMs[k] > 0) {
        gates++;
        const ms = k === 0 ? run.sectorsMs[0] : run.sectorsMs[0] + run.sectorsMs[1];
        const beat = view.target?.splits[k] ?? view.targetAt(view.gates[k]);
        const place = view.placeAt(k, ms);
        const deltaMs = beat === null || beat === undefined ? null : ms - beat;
        setPassed({ gate: k, ms, deltaMs, place });
        // The quickest there of all chimes higher than the time to beat, beaten; a gate behind it passes in silence
        if (!run.lost) {
          if (place === 1) playLineCue("sector_best");
          else if (deltaMs !== null && deltaMs <= 0) playLineCue("sector_pb");
        }
        holdUntil = now + GATE_HOLD_MS;
      } else if (holdUntil && now > holdUntil) {
        holdUntil = 0;
        setPassed(null);
      }
      if (now - gapAt < GAP_EVERY_MS || !gap.current) return;
      gapAt = now;
      const beat = view.targetAt(run.s);
      const ahead = beat === null ? null : run.ms - beat;
      gap.current.textContent = ahead === null ? formatLapTime(Math.max(0, Math.round(run.ms))) : formatDeltaFit(ahead / 1000, 2);
      gap.current.dataset.side = ahead === null ? "none" : ahead <= 0 ? "ahead" : "behind";
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [view]);

  const gateLabel = (k: 0 | 1) => view.gateNames[k] ?? tx("gate", { n: k + 1 });
  const target = view.target;
  const beat = target ? tx(`target.${target.kind}`, { name: rival ?? "" }) : null;

  return (
    <div data-hill-strip="" className={cx("lc-arrive flex items-center gap-4 rounded-lc-row px-3.5 py-2 text-lc-chalk short:gap-3 short:px-3 short:py-1.5", HUD_GLASS)}>
      <span className="flex flex-col gap-0.5 whitespace-nowrap">
        <span className="lc-title text-[13px] leading-none">{view.runs > 1 ? tx("sessionRun", { run: view.run, runs: view.runs }) : tx(`session.${view.session === "final" ? "final" : "practice"}`)}</span>
        {lost ? (
          <span className="flex items-center gap-1 text-[12px] leading-none font-semibold text-lc-loss">
            <Icon name="close" size="xs" />
            {tx(`lost.${lost}`)}
          </span>
        ) : beat ? (
          <span className="text-[12px] leading-none text-lc-fog">{beat}</span>
        ) : null}
      </span>

      {/* The hill, climbed from the start side; its two gates */}
      <span aria-hidden className="relative block h-7 w-36 shrink-0 max-sm:hidden short:w-28" dir="ltr">
        <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
          <clipPath id="hill-climbed">
            <rect ref={climbed} x="0" y="0" width="0" height="24" />
          </clipPath>
          <polyline points={line} fill="none" vectorEffect="non-scaling-stroke" strokeWidth="2" className="stroke-lc-slate" />
          <polyline points={line} fill="none" vectorEffect="non-scaling-stroke" strokeWidth="3" clipPath="url(#hill-climbed)" className="stroke-lc-volt" />
          {view.gates.map((s, k) => (
            <line key={k} x1={(100 * s) / view.finishS} x2={(100 * s) / view.finishS} y1="5" y2="22" vectorEffect="non-scaling-stroke" strokeWidth="1.5" className="stroke-lc-chalk/45" />
          ))}
        </svg>
      </span>

      {passed ? (
        <span key={passed.gate} role="status" className="lc-arrive flex items-center gap-2.5 whitespace-nowrap">
          <span className="flex flex-col gap-0.5">
            <span className="max-w-40 truncate text-[12px] leading-none text-lc-fog">{gateLabel(passed.gate)}</span>
            <span className="lc-data text-[15px] leading-none font-bold">{formatLapTime(passed.ms)}</span>
          </span>
          {passed.deltaMs !== null ? <DeltaBadge seconds={passed.deltaMs / 1000} size="md" /> : null}
          {passed.place !== null ? <span className="text-[12px] font-semibold text-lc-chalk">{tx("placeSoFar", { place: passed.place })}</span> : null}
        </span>
      ) : phase === "staged" ? (
        <span className="lc-data min-w-20 text-end text-[17px] leading-none font-bold">{target ? formatLapTime(target.ms) : tx("noTarget")}</span>
      ) : (
        <span
          ref={gap}
          data-side="none"
          className="lc-data min-w-20 text-end text-[19px] leading-none font-bold data-[side=ahead]:text-lc-gain data-[side=behind]:text-lc-loss"
        />
      )}
    </div>
  );
};

const FinishCard: React.FC<{ hill: HillClimbWeekend; card: HillCardView; view: HillRunView; rival: string | null; paused: boolean }> = ({ hill, card, view, rival, paused }) => {
  const tx = useTranslations("hud.hillRun");
  const tm = useTranslations("menu.hillClimb");
  const root = useRef<HTMLDivElement | null>(null);
  const { run, target, stopped } = card;
  const ms = runMs(run);
  const { backToPaddock, runAgain, again, watchRun } = hill;
  // Over the line in the lead, or quicker than the time to beat
  const chime = ms === null ? null : card.place === 1 ? "lap_best" : target && ms <= target.ms ? "lap_pb" : null;
  useEffect(() => {
    if (chime) playLineCue(chime);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rolling out it hangs under the gear and speed; once the car stands and is filmed from outside, it lies low as a
  // caption does, off the car
  const page = useUiPortalRoot();
  const low = stopped && page !== null;

  // Stopped at the top: the buttons take the cursor, and without a choice it goes back to the paddock
  useFocusNav(root, { enabled: stopped && !paused, keyboardBack: false, autoFocus: true });
  const rail = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!stopped || paused) return;
    let left = LEAVE_AFTER_S;
    let at = performance.now();
    const timer = window.setInterval(() => {
      // (by the clock, a second at the most: a slow page doesn't stretch it, a stalled one doesn't skip it)
      const now = performance.now();
      left -= Math.min(1, (now - at) / 1000);
      at = now;
      if (rail.current) rail.current.style.transform = `scaleX(${Math.max(0, left / LEAVE_AFTER_S)})`;
      if (left > 0) return;
      window.clearInterval(timer);
      backToPaddock();
    }, 100);
    return () => window.clearInterval(timer);
  }, [stopped, paused, backToPaddock]);

  const clock = (at: 0 | 1 | 2): number | null => (at === 2 ? run.ms : run.splits[at]);
  const beat = (at: 0 | 1 | 2): number | null => (!target ? null : at === 2 ? target.ms : (target.splits[at] ?? view.targetAt(view.gates[at])));
  const gateLabel = (k: 0 | 1 | 2) => (k === 2 ? tx("finish") : (view.gateNames[k] ?? tx("gate", { n: k + 1 })));
  const beatName = target ? tx(`target.${target.kind}`, { name: rival ?? "" }) : null;
  const headline =
    ms === null ? tx(`status.${run.status === "jump" || run.status === "dnf" ? run.status : "invalid"}`) : card.place === null ? tx("session.practice") : card.session === "final" ? tx("placeSoFar", { place: card.place }) : tx("provisional", { place: card.place });

  const body = (
    <div
      ref={root}
      // Left to right in every language, as the HUD it comes from, and out of the browser's page translation: the
      // page's body it lands in is neither
      dir="ltr"
      translate="no"
      role="dialog"
      aria-modal="false"
      aria-label={tx("cardLabel")}
      data-hill-card={run.status}
      inert={low && paused}
      className={cx(
        "lc-arrive pointer-events-auto flex flex-col gap-3 overflow-hidden rounded-lc-tile p-4 text-lc-chalk short:gap-2 short:p-3",
        low
          ? "lc-ui-zoom fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] z-(--z-lc-toast) mx-auto w-[min(46rem,calc(100cqw-2rem))] short:bottom-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]"
          : "relative w-[min(32rem,calc(100cqw-2rem))]",
        low && paused && "invisible",
        HUD_GLASS,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className={cx("lc-title text-[20px] leading-tight short:text-[16px]", ms === null && "text-lc-loss")}>{headline}</span>
          {ms === null ? (
            <span className="text-[13px] leading-snug text-lc-fog">{tx(`why.${run.status === "clean" ? "invalid" : run.status}`)}</span>
          ) : card.cut ? (
            <span>
              {card.cut.through ? (
                <Badge tone="good" size="sm" icon="success">
                  {tx("through", { count: SHOOTOUT_ENTRIES })}
                </Badge>
              ) : (
                <Badge tone="warn" size="sm" icon="warning">
                  {tx("outside", { count: SHOOTOUT_ENTRIES })}
                </Badge>
              )}
            </span>
          ) : null}
        </div>
        {run.ms !== null ? (
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className={cx("lc-data text-[30px] leading-none font-bold short:text-[22px]", ms === null && "text-lc-slate line-through decoration-2")}>{formatLapTime(run.ms)}</span>
            {ms !== null && target ? <DeltaBadge seconds={(ms - target.ms) / 1000} size="md" /> : null}
          </span>
        ) : null}
      </div>

      {run.splits[0] !== null || run.ms !== null ? (
        <dl className="m-0 grid grid-cols-3 gap-px overflow-hidden rounded-lc-row bg-lc-line/70">
          {([0, 1, 2] as const).map((k) => {
            const t = clock(k);
            const b = beat(k);
            const d = t !== null && b !== null ? (t - b) / 1000 : null;
            return (
              <div key={k} className="lc-arrive flex min-w-0 flex-col gap-1 bg-lc-well/90 px-2.5 py-2 short:py-1.5" style={{ animationDelay: `${300 + 80 * k}ms` }}>
                <dt className="truncate text-[12px] leading-none text-lc-slate">{gateLabel(k)}</dt>
                <dd className="lc-data m-0 flex flex-wrap items-baseline gap-x-2 text-[14px] leading-none font-bold">
                  {t !== null ? formatLapTime(t) : "–"}
                  {d !== null ? (
                    <span className={cx("inline-flex items-center gap-0.5 text-[12px]", d <= 0 ? "text-lc-gain" : "text-lc-loss")}>
                      <Trend direction={d <= 0 ? "up" : "down"} />
                      {formatDelta(d)}
                    </span>
                  ) : null}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}

      {beatName || card.toOwnMs !== null || card.cut?.ms ? (
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[13px] leading-snug text-lc-fog">
          {beatName && target ? <span dir="auto">{tx("against", { who: beatName, time: formatLapTime(target.ms) })}</span> : null}
          {card.toOwnMs !== null ? <span dir="auto">{tx("ownBest", { gap: formatDelta(card.toOwnMs / 1000) })}</span> : null}
          {card.cut?.ms ? <span dir="auto">{tx("cut", { count: SHOOTOUT_ENTRIES, time: formatLapTime(card.cut.ms) })}</span> : null}
        </p>
      ) : null}

      {/* Rolling to a stop first: nothing to press by accident. A jumped start can go back at once */}
      {stopped || run.status === "jump" ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="md" icon={<Icon name="back" />} onClick={backToPaddock} data-nav-default="">
            {tx("paddock")}
          </Button>
          {again ? (
            <Button variant="secondary" size="md" icon={<Icon name="restart" />} onClick={runAgain}>
              {again === "practice" ? tx("again") : again === "next" ? tm("session.quali2") : tx("againMulligan", { count: hill.weekend?.mulligansLeft ?? 0 })}
            </Button>
          ) : null}
          {stopped ? (
            <Button variant="secondary" size="md" icon={<Icon name="replay" />} onClick={watchRun}>
              {tx("watch")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {stopped ? <span ref={rail} aria-hidden className="absolute inset-x-0 bottom-0 block h-0.5 origin-left bg-lc-volt rtl:origin-right" /> : null}
    </div>
  );
  return low ? createPortal(body, page) : body;
};
