import React from "react";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { ProgressBar } from "@/components/ui/Progress";
import { cx } from "@/components/ui/styles";

/*
 * The loading screen's one layout (docs/DESIGN.md "The loading screen"): the route's placeholder before any script
 * (src/app/play/loading.tsx), TrackGate's wait for the circuit's data and the simulator's code, and the simulator's own
 * LoadingScreen all draw this, so one hands over to the next with nothing moving. No hooks and no browser API: the
 * placeholder renders on the server.
 *
 * The circuit has the middle of the screen, as a solid on a drawn floor (TrackRelief). Its name is at the top, and how
 * far the load has come at the foot, beside a tip and the makers.
 *
 * Everything that moves on its own runs on the compositor, so it keeps going while the main thread compiles shaders or
 * parses a model: the bar's fill slides and creeps by `translate` (ProgressBar) and a faint band crosses it (`lc-sheen`).
 * The number, the lights and the circuit change only with a new value.
 *
 * From `lg` the foot is a fixed height, so the lines that come later (a note, the tip, the makers) never move the number
 * or the circuit; a longer foot runs on below the screen's edge, and the screen scrolls. Below `lg` it is one column, on
 * a landscape phone two, and there the circuit and its name keep a fixed height. The circuit's box and the floor are
 * there from the first paint, empty until it is known.
 */

/** The cover's own box: over everything but dialogs, zoomed with the UI, scrolling when it does not fit */
export const LOADING_ROOT =
  "lc-ui-zoom fixed inset-0 z-(--z-lc-loading) flex flex-col overflow-y-auto bg-lc-void text-lc-chalk";

export const LIGHTS = 5;

/** The five start lights: red one by one as it fills, out (green here) when ready */
function StartLights({ lit, out, label }: { lit: number; out: boolean; label: string }) {
  return (
    <div role="img" aria-label={label} className="flex shrink-0 gap-2 phone:gap-1.5">
      {Array.from({ length: LIGHTS }, (_, i) => (
        <span
          key={i}
          className={cx(
            "size-5 rounded-full phone:size-4",
            out ? "bg-lc-gain" : i < lit ? "bg-lc-crimson" : "bg-lc-titanium inset-ring inset-ring-lc-line",
          )}
        />
      ))}
    </div>
  );
}

/** The floor the circuit stands on: a square grid seen from where the relief is, fading out toward the words */
function Floor() {
  return (
    <svg
      aria-hidden
      className="pointer-events-none fixed inset-0 size-full text-lc-titanium [mask-image:radial-gradient(ellipse_72%_62%_at_50%_46%,black_35%,transparent)]"
    >
      <defs>
        <pattern id="lc-loading-floor" width="104" height="104" patternUnits="userSpaceOnUse" patternTransform="scale(1 0.56) rotate(24)">
          <path d="M104 0H0V104" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#lc-loading-floor)" />
    </svg>
  );
}

export interface LoadingShellProps {
  /** The whole way's progress shown, 0..1: the bar (it eases and creeps on its own between values) */
  value: number;
  /** The number shown, 0..100 (the caller keeps it below 100 until the wait is over) */
  percent: number;
  /** Lamps lit (0..LIGHTS), and whether they are out (green: ready to go) */
  lit: number;
  lightsOut: boolean;
  /** The lights' name for screen readers */
  lightsLabel: string;
  /** What the wait is now, in words; it names the bar too */
  stage: string;
  /** A figure beside the words (the graphics' count while they are prepared) */
  detail?: string;
  /** The bar's tone: quiet while loading (the circuit is what lights up), `good` once ready */
  tone?: "neutral" | "good";
  /** The bar's read-out for screen readers (default the percentage) */
  valueText?: string;
  /** A new load's bar starts from nothing (the bar never goes back while it stays mounted) */
  barKey?: React.Key;
  /** The live lines under the bar (a failure, the graphics note) */
  notes?: React.ReactNode;
  /** A tip, in its fixed-height line */
  tip?: React.ReactNode;
  /** The makers' lines */
  makers?: React.ReactNode;
  /** After the makers: the placeholder's lines for a game that never starts */
  extra?: React.ReactNode;
  /** The circuit (it fills its box, which is there without it), its name and line */
  drawing?: React.ReactNode;
  circuitName?: React.ReactNode;
  circuitLine?: React.ReactNode;
}

/** The content inside the cover's root (LOADING_ROOT): the caller owns the root, its state and its exit */
export function LoadingShell({
  value,
  percent,
  lit,
  lightsOut,
  lightsLabel,
  stage,
  detail,
  tone = "neutral",
  valueText,
  barKey,
  notes,
  tip,
  makers,
  extra,
  drawing,
  circuitName,
  circuitLine,
}: LoadingShellProps) {
  return (
    <>
      <Floor />
      <div
        className={cx(
          "@container relative mx-auto grid w-full max-w-[1760px] flex-1 content-start gap-x-10 gap-y-5",
          "pt-[max(clamp(20px,4vh,44px),env(safe-area-inset-top))] pb-[max(clamp(16px,3.4vh,36px),env(safe-area-inset-bottom))]",
          "ps-[max(1.25rem,env(safe-area-inset-left))] pe-[max(1.25rem,env(safe-area-inset-right))] sm:ps-[max(2.5rem,env(safe-area-inset-left))] sm:pe-[max(2.5rem,env(safe-area-inset-right))] lg:ps-[max(3.5rem,env(safe-area-inset-left))] lg:pe-[max(3.5rem,env(safe-area-inset-right))]",
          "grid-cols-[minmax(0,1fr)] [grid-template-areas:'logo'_'circuit'_'status'_'words']",
          "lg:grid-cols-2 lg:grid-rows-[auto_minmax(13rem,1fr)_auto] lg:content-stretch lg:[grid-template-areas:'logo_name'_'circuit_circuit'_'status_words']",
          "short:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] short:grid-rows-[3.6rem_auto_1fr] short:content-start short:gap-y-3 short:[grid-template-areas:'logo_name'_'status_circuit'_'words_circuit']",
        )}
      >
        <div className="[grid-area:logo]">
          {/* The tagline would wrap on a phone, and in half a small window at a large interface size */}
          <div className="phone:hidden lg:@max-[55rem]:hidden">
            <LibreCorsaLogo variant="full" size="md" />
          </div>
          <div className="hidden phone:block lg:@max-[55rem]:block">
            <LibreCorsaLogo variant="compact" size="md" />
          </div>
        </div>

        {/* The circuit as it loads, and its name: its box is there from the first paint. In one column they share a fixed
            height, so a name that takes two lines makes the drawing smaller and moves nothing under it */}
        <div className="flex h-[calc(clamp(180px,min(34vh,60vw),420px)+6rem)] min-w-0 flex-col gap-4 [grid-area:circuit] lg:contents short:contents">
          <div className="relative min-h-0 min-w-0 flex-1 lg:[grid-area:circuit] short:h-[min(240px,58vh)] short:[grid-area:circuit]">{drawing}</div>
          <div className="flex min-w-0 flex-col items-center gap-1.5 text-center lg:items-end lg:text-end lg:[grid-area:name] short:items-end short:gap-0.5 short:text-end short:[grid-area:name]">
            <span className="lc-h2 max-w-full text-lc-chalk short:text-lc-tile">{circuitName ?? "\u00a0"}</span>
            <span className="lc-body text-balance text-lc-slate short:text-lc-caption">{circuitLine ?? "\u00a0"}</span>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3 [grid-area:status] lg:h-[clamp(13.5rem,29vh,17rem)] lg:max-w-[36rem] short:gap-2">
          {/* The lights end where the bar does, after room for "100%", so the number never moves them; under it where a
              large interface size leaves no room beside it */}
          <div className="flex flex-wrap items-end justify-between gap-x-4">
            <span className="lc-disp min-w-[2.72em] text-[clamp(64px,min(9.4cqw,15.5vh),148px)] tracking-[-0.02em] text-lc-chalk tabular-nums phone:text-[64px] short:text-[44px]">
              {percent}%
            </span>
            <span className="pb-[0.7em] phone:pb-2.5 short:pb-1.5">
              <StartLights lit={lit} out={lightsOut} label={lightsLabel} />
            </span>
          </div>
          {/* What the wait is now, and the bar for the whole way to driving */}
          <div className="flex min-w-0 flex-col gap-2">
            <span aria-hidden className="flex min-w-0 items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-lc-row-lg leading-tight font-medium text-lc-chalk short:text-lc-ui">{stage}</span>
              {detail ? <span className="lc-data shrink-0 text-lc-caption text-lc-fog">{detail}</span> : null}
            </span>
            {/* The band over the bar marks the wait alive while no new value comes (still where motion is reduced) */}
            <span className="lc-sheen block rounded-lc-nub">
              <ProgressBar key={barKey} size="sm" value={value} label={stage} tone={tone} valueText={valueText ?? `${percent}%`} />
            </span>
          </div>
          {notes}
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 [grid-area:words] lg:ms-auto lg:h-[clamp(13.5rem,29vh,17rem)] lg:w-full lg:max-w-[27rem]">
          <div className="min-h-[2.9em] lg:mt-auto lg:flex lg:items-end">{tip}</div>
          {makers}
          {extra}
        </div>
      </div>
    </>
  );
}
