"use client";

/**
 * A hill climb shootout as television shows it, over the hill itself: the order at the side, the car on its way up with
 * its driver, its gates and its clock along the foot, and a plate that wipes the picture from one run to the next. The
 * picture behind is the rival's run on the circuit's TV cameras (hill-film-player.ts), or the hill from the air.
 */
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl/react";
import { DriverSilhouette, SceneBug } from "@/components/hud/pre-race/show-parts";
import { formatDelta, formatLapTime, formatSpeed, speedUnit } from "@/components/hud/hud-format";
import { NoTime, useRowTravel, type HillWho, type TimingRow } from "@/components/hillclimb/hill-ui";
import { Button, cx } from "@/components/ui";
import { Icon, Trend } from "@/components/ui/icons";
import { hillFilmAt } from "@/lib/hillclimb/hill-film";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";

/** The plate's way in and out (ms): globals.css `lc-air-plate` */
export const PLATE_MS = 420;

export interface HillAirRunner {
  who: HillWho;
  car: string;
  run: HillRun | null;
  /** Gates (and the finish) behind it */
  step: number;
  /** It has stopped on the way */
  out: boolean;
  /** Its run is on film: the clock and the speed run with it */
  filmed: boolean;
  /** Its place as it crosses the line */
  place: number | null;
}

/** The driver whose time leads, beside their car between the others' runs (render/leader-spot.ts) */
export interface HillAirLeader {
  who: HillWho;
  car: string;
  mood: "waits" | "holds" | "falls" | "wins";
  ms: number;
  place: number;
  /** Every car is home: the place stands */
  final: boolean;
  /** Behind the new leader, 0 while it leads */
  gapMs: number;
}

export const HillBroadcast: React.FC<{
  title: string;
  batch: string;
  count: string;
  rows: readonly TimingRow[];
  /** The car on the hill; null in the leader's spot */
  runner: HillAirRunner | null;
  leader?: HillAirLeader | null;
  gates: readonly string[];
  /** The time to beat and whose it is */
  lead: { name: string; ms: number } | null;
  /** The quickest anyone has been to each gate and the finish (ms) */
  best: readonly (number | null)[];
  skipLabel: string;
  /** The plate is over the picture: the car's own graphics open as it goes */
  covered: boolean;
  /** Said under the count: what is waited for */
  note?: string | null;
  /** On to the next run; absent where this one is the last to watch */
  onNext?: () => void;
  onSkip: () => void;
}> = ({ title, batch, count, rows, runner, leader, gates, lead, best, skipLabel, covered, note, onNext, onSkip }) => {
  const tx = useTranslations("menu.hillClimb");
  const quiet = useQuiet();
  return (
    <section data-hill-air="" aria-label={tx("onTheHill")} className="flex min-h-0 flex-1 flex-col justify-between gap-4 short:gap-2">
      <div className="flex items-start justify-between gap-4">
        <Tower rows={rows} label={title} />
        <div className="flex flex-col items-end gap-2.5 short:gap-1.5">
          <SceneBug primary={title} secondary={batch} accent={count} />
          {note ? (
            <span role="status" className="lc-show-wipe bg-lc-void/92 px-3 py-1.5 text-[15px] font-semibold text-lc-chalk short:text-[13px]">
              {note}
            </span>
          ) : null}
          <div className={cx("flex flex-wrap justify-end gap-2 transition-opacity duration-lc-slow", quiet && "opacity-0")}>
            {/* The cursor starts on the smaller step: a press while the buttons are out of sight goes one run on */}
            {onNext ? (
              <Button size="md" variant="secondary" icon={<Icon name="next" />} onClick={onNext} data-nav-default="">
                {tx("air.nextRun")}
              </Button>
            ) : null}
            <Button size="md" variant="secondary" icon={<Icon name="skip" />} onClick={onSkip} data-nav-default={onNext ? undefined : ""}>
              {skipLabel}
            </Button>
          </div>
        </div>
      </div>
      {covered ? null : leader ? <LeaderThird leader={leader} /> : !runner ? null : <LowerThird key={runner.who.code + runner.who.name} runner={runner} gates={gates} lead={lead} best={best} />}
    </section>
  );
};

/** Nothing pressed or moved for this long: the buttons leave the picture, and any move brings them back (ms) */
const QUIET_MS = 3000;
function useQuiet(): boolean {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    let timer = 0;
    const stir = () => {
      setQuiet(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setQuiet(true), QUIET_MS);
    };
    stir();
    const events = ["pointermove", "pointerdown", "keydown", "focusin"] as const;
    for (const e of events) window.addEventListener(e, stir, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, stir);
    };
  }, []);
  return quiet;
}

/** The order so far, then the ones still to go: eight rows at the side of the picture */
const Tower: React.FC<{ rows: readonly TimingRow[]; label: string }> = ({ rows, label }) => {
  const list = useRowTravel(rows.map((r) => r.id).join(" "));
  return (
    <ol ref={list} aria-label={label} className="lc-show-wipe m-0 flex w-[clamp(210px,23vw,300px)] list-none flex-col gap-0.5 p-0">
      {rows.map((r) => {
        const leads = r.place === 1;
        return (
          <li
            key={r.id}
            data-row={r.id}
            className={cx(
              "flex h-8 items-center gap-2 overflow-hidden bg-lc-void/88 pe-2.5 text-lc-chalk short:h-[22px] short:gap-1.5",
              r.live && "bg-lc-titanium/95 outline outline-1 -outline-offset-1 outline-lc-chalk/80",
              r.who.player && "outline outline-1 -outline-offset-1 outline-lc-volt",
            )}
          >
            <span
              className={cx(
                "lc-data grid h-full w-8 shrink-0 place-items-center text-[14px] font-bold short:w-6 short:text-[12px]",
                leads ? "bg-lc-gain text-lc-void" : r.place !== null ? "bg-lc-line text-lc-chalk" : "bg-lc-titanium/80 text-lc-slate",
              )}
            >
              {r.place ?? "–"}
            </span>
            {/* The driver's colour: data */}
            <span aria-hidden className="h-[55%] w-1 shrink-0" style={{ backgroundColor: r.who.color }} />
            <span className={cx("min-w-0 flex-1 truncate text-[14px] font-semibold short:text-[12px]", r.waiting && !r.live ? "text-lc-slate" : "text-lc-chalk")}>{r.who.name}</span>
            {r.waiting ? null : (
              <span className="lc-data shrink-0 text-[13px] font-bold short:text-[12px]">
                {r.ms !== null ? <bdi>{r.gapMs === null ? formatLapTime(r.ms) : formatDelta(r.gapMs / 1000)}</bdi> : r.status ? <NoTime status={r.status} /> : "–"}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
};

/** Who it is: the driver in their colour, the car over the name */
const ThirdName: React.FC<{ who: HillWho; car: string }> = ({ who, car }) => (
  <div className="relative flex w-full max-w-[34rem] items-stretch">
    <div aria-hidden className="lc-show-wipe relative w-[84px] shrink-0 overflow-hidden short:w-[56px]" style={{ backgroundImage: `linear-gradient(160deg, ${who.color}, color-mix(in srgb, ${who.color} 30%, var(--color-lc-void)))` }}>
      <DriverSilhouette color={who.color} className="lc-cast-rise absolute inset-x-0 bottom-0 mx-auto block h-[92%] w-auto" />
    </div>
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="lc-show-wipe flex h-7 items-center bg-lc-chalk px-3 text-[14px] font-bold text-lc-void short:h-5 short:text-[12px]">
        <span className="truncate">{car}</span>
      </span>
      <span className="lc-show-wipe flex min-h-12 items-center bg-lc-void/92 px-3 py-1.5 short:min-h-8 short:py-1" style={{ animationDelay: "160ms" }}>
        <span className="lc-disp truncate text-[30px] text-lc-chalk short:text-[19px]">{who.name}</span>
      </span>
    </div>
  </div>
);

/** The car on the hill: car, driver, then the rail with the time to beat, the gates and the clock, each opening in turn */
const LowerThird: React.FC<{ runner: HillAirRunner; gates: readonly string[]; lead: { name: string; ms: number } | null; best: readonly (number | null)[] }> = ({ runner, gates, lead, best }) => {
  const tx = useTranslations("menu.hillClimb");
  const hud = useTranslations("hud.hillRun");
  const { who, car, run, step, out, filmed, place } = runner;
  const ms = runMs(run);
  const home = step >= 3 && ms !== null;
  const times = [run?.splits[0] ?? null, run?.splits[1] ?? null, ms];
  // What the last gate was worth: said over the rail until the next one
  const at = home ? 2 : Math.min(step, 2) - 1;
  const shown = at >= 0 ? times[at] : null;
  const quickest = shown !== null && (best[at] === null || shown < best[at]!);
  const words = out && run ? null : home ? (place === 1 ? tx("air.leads") : place !== null ? tx("place", { place }) : null) : quickest && best[at] !== null ? tx("air.quickestAt", { gate: gates[at] }) : null;
  return (
    <div className="flex w-[min(44rem,100%)] flex-col items-start">
      <div role="status" className="flex h-9 items-end pb-1.5 short:h-7">
        {out && run ? (
          <span className="lc-show-wipe bg-lc-void/92 px-3 py-1 text-[15px] font-semibold short:text-[13px]">
            <NoTime status={run.status} />
          </span>
        ) : words ? (
          <span key={words} className={cx("lc-show-wipe lc-disp px-3 py-1.5 text-[17px] leading-none short:text-[14px]", quickest ? "bg-lc-best text-lc-void" : "bg-lc-chalk text-lc-void")}>
            {words}
          </span>
        ) : null}
      </div>

      <ThirdName who={who} car={car} />

      <div className="lc-show-wipe flex w-full items-stretch overflow-hidden border-t-2 border-lc-volt bg-lc-void/92" style={{ animationDelay: "320ms" }}>
        <span className="flex min-w-0 flex-[1.2] flex-col justify-center gap-1 px-3 py-2 max-sm:hidden short:py-1.5">
          <span className="truncate text-[12px] leading-none text-lc-slate">{lead ? hud("target.leader", { name: lead.name }) : hud("noTarget")}</span>
          <span className="lc-data text-[17px] leading-none font-bold text-lc-chalk short:text-[14px]">{lead ? formatLapTime(lead.ms) : "–"}</span>
        </span>
        <ol className="m-0 flex min-w-0 flex-[2.4] list-none items-stretch gap-0.5 p-0">
          {gates.map((gate, k) => {
            const t = step > k ? times[k] : null;
            const b = best[k];
            const first = t !== null && (b === null || t < b);
            return (
              <li key={k} className={cx("flex min-w-0 flex-1 flex-col justify-center gap-1 px-2.5 py-2 transition-colors duration-lc-fast short:py-1.5", t === null ? "bg-lc-titanium/55" : first ? "bg-lc-best text-lc-void" : "bg-lc-titanium text-lc-chalk")}>
                <span className={cx("truncate text-[12px] leading-none", t === null || !first ? "text-lc-slate" : "")}>{gate}</span>
                <span className="lc-data flex items-center gap-1 text-[14px] leading-none font-bold whitespace-nowrap short:text-[12px]">
                  {t === null ? (
                    <span className="text-lc-dim">–</span>
                  ) : b === null ? (
                    <bdi>{formatLapTime(t)}</bdi>
                  ) : (
                    <>
                      <Trend direction={t <= b ? "up" : "down"} className={first ? "" : "text-lc-loss"} />
                      <bdi>{formatDelta((t - b) / 1000)}</bdi>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
        <LiveClock filmed={filmed} stopped={home || out} ms={home ? ms : out ? null : shown} />
      </div>
    </div>
  );
};

/** The player in the leader's spot: the name, the time, and what the run just seen did to it */
const LeaderThird: React.FC<{ leader: HillAirLeader }> = ({ leader }) => {
  const tx = useTranslations("menu.hillClimb");
  const hud = useTranslations("hud.hillRun");
  const { who, car, mood, ms, place, final, gapMs } = leader;
  return (
    <div className="flex w-[min(34rem,100%)] flex-col items-start">
      <div role="status" className="flex h-9 items-end pb-1.5 short:h-7">
        {mood === "waits" ? null : (
          <span className={cx("lc-show-wipe lc-disp px-3 py-1.5 text-[17px] leading-none text-lc-void short:text-[14px]", mood === "falls" ? "bg-lc-chalk" : "bg-lc-best")} style={{ animationDelay: "240ms" }}>
            {tx(`air.${mood}`)}
          </span>
        )}
      </div>
      <ThirdName who={who} car={car} />
      <div className="lc-show-wipe flex w-full items-center justify-between gap-4 border-t-2 border-lc-volt bg-lc-void/92 px-3 py-2 short:py-1.5" style={{ animationDelay: "320ms" }}>
        <span className="text-[15px] leading-none font-semibold text-lc-fog short:text-[13px]">{final ? tx("place", { place }) : hud("placeSoFar", { place })}</span>
        <span className="flex items-baseline gap-3">
          {gapMs > 0 ? <bdi className="lc-data text-[15px] leading-none font-bold text-lc-loss short:text-[13px]">{formatDelta(gapMs / 1000)}</bdi> : null}
          <span className="lc-data text-[24px] leading-none font-bold text-lc-chalk short:text-[17px]">{formatLapTime(ms)}</span>
        </span>
      </div>
    </div>
  );
};

/** The run's clock and the car's speed with the film; the last gate's time without one */
const LiveClock: React.FC<{ filmed: boolean; stopped: boolean; ms: number | null }> = ({ filmed, stopped, ms }) => {
  const clock = useRef<HTMLSpanElement | null>(null);
  const speed = useRef<HTMLSpanElement | null>(null);
  const live = filmed && !stopped;
  useEffect(() => {
    if (!filmed) return;
    let raf = 0;
    let at = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - at < 50) return;
      at = now;
      if (live && clock.current) clock.current.textContent = formatLapTime(Math.max(1, Math.round(hillFilmAt.ms))).slice(0, -2);
      if (speed.current) speed.current.textContent = formatSpeed(hillFilmAt.speedKmh);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [filmed, live]);
  return (
    <span className="flex shrink-0 flex-col items-end justify-center gap-1 border-s border-lc-line px-3 py-1.5">
      <span key={live ? "live" : "set"} ref={clock} aria-hidden={live || undefined} className="lc-data min-w-[6.5ch] text-end text-[24px] leading-none font-bold text-lc-chalk short:text-[17px]">
        {live ? null : ms !== null ? formatLapTime(ms) : "–"}
      </span>
      {filmed ? (
        <span aria-hidden className="lc-data text-[12px] leading-none text-lc-slate">
          <span ref={speed} /> {speedUnit()}
        </span>
      ) : null}
    </span>
  );
};

/**
 * The plate between two runs: it wipes in over the picture, holds with the next driver on it, and wipes on. `cover`: it
 * is over the picture. `note`: what it waits for
 */
export const HillPlate: React.FC<{ cover: boolean; next: { who: HillWho; car: string } | null; opening: string | null; note?: string | null }> = ({ cover, next, opening, note }) => {
  const tx = useTranslations("menu.hillClimb");
  const [stage, setStage] = useState<"off" | "in" | "out">(cover ? "in" : "off");
  const [held, setHeld] = useState(next && { ...next, opening });
  useEffect(() => {
    if (cover) {
      setStage("in");
      return;
    }
    setStage((s) => (s === "in" ? "out" : s));
    const timer = window.setTimeout(() => setStage("off"), PLATE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [cover]);
  useEffect(() => {
    if (cover) setHeld(next && { ...next, opening });
  }, [cover, next, opening]);
  if (stage === "off") return null;
  return createPortal(
    <div aria-hidden data-stage={stage} className="lc-air-plate lc-ui-zoom pointer-events-none fixed inset-0 z-[calc(var(--z-lc-menu)+1)] flex flex-col justify-end bg-lc-void">
      <div className="lc-show-stripes absolute inset-0 opacity-60" />
      <div className="absolute inset-y-0 start-0 w-3 bg-lc-volt" />
      {held ? (
        <div key={held.who.name} className="relative flex items-end gap-6 px-[max(2.5rem,6vw)] pb-[max(2rem,10vh)] short:gap-4 short:pb-8">
          <DriverSilhouette color={held.who.color} className="lc-cast-rise h-[clamp(120px,34vh,300px)] w-auto shrink-0" />
          <div className="flex min-w-0 flex-col gap-2 pb-2">
            <span className="lc-title text-[18px] text-lc-volt short:text-[14px]">{held.opening ?? tx("air.nextUp")}</span>
            <span className="lc-disp truncate text-[clamp(34px,6vw,84px)] text-lc-chalk">{held.who.name}</span>
            <span className="truncate text-[clamp(16px,1.6vw,24px)] font-semibold text-lc-fog">{held.car}</span>
          </div>
        </div>
      ) : null}
      {note ? (
        <p className="lc-body absolute top-[max(2rem,8vh)] start-[max(2.5rem,6vw)] m-0 flex items-center gap-3 text-lc-chalk short:top-6">
          <Icon name="downloading" size="md" /> {note}
        </p>
      ) : null}
    </div>,
    document.body,
  );
};
