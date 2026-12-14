"use client";

import React, { useEffect, useState } from "react";
import {
  Button,
  DURATION,
  DURATION_MS,
  EASE,
  SCRIM,
  Z,
  cx,
  type DurationToken,
  type EaseToken,
  type ZTier,
} from "@/components/ui";

const CARD = "rounded-lc-card border border-white/9 bg-lc-carbon/82 p-4.5";

const DURATION_USE: Record<DurationToken, string> = {
  instant: "A state that must feel immediate, such as a press",
  fast: "Focus, hover and value changes on a control (MOTION), popovers",
  base: "Parts that change shape or reveal, panel entrances, toasts",
  slow: "Larger moves across a screen",
  scene: "Whole-screen changes and short entrance sequences",
};

const CURVES: { token: EaseToken; title: string; spec: string }[] = [
  { token: "enter", title: "Enter (ease-lc)", spec: "cubic-bezier(0.2, 0.8, 0.2, 1), the house curve" },
  { token: "exit", title: "Exit (ease-lc-exit)", spec: "cubic-bezier(0.4, 0, 1, 1), for anything leaving" },
  { token: "spring", title: "Spring (ease-lc-spring)", spec: "linear() spring, about 3% past and back; cubic-bezier fallback" },
];

const SCRIMS: { token: keyof typeof SCRIM; title: string; spec: string }[] = [
  { token: "dialog", title: "Dialog scrim", spec: "lc-scrim-dialog: void at 72%, blur 6 px. Behind a modal or a confirmation." },
  { token: "menu", title: "Menu scrim", spec: "lc-scrim-menu: void at 88%, blur 12 px. Behind a full-screen menu." },
];

const SIZE_ROLES = [
  { cls: "text-lc-ui", title: "UI", spec: "14 px / 1.375" },
  { cls: "text-lc-ui-sm", title: "Small UI", spec: "13 px / 1.375" },
  { cls: "text-lc-caption", title: "Caption", spec: "12 px / 1.4" },
  { cls: "text-lc-micro", title: "Micro", spec: "11 px / 1.3" },
] as const;

const Z_USE: Record<ZTier, string> = {
  hud: "The driving HUD",
  touch: "Touch pads",
  toast: "Toasts, the camera and drive mode calls",
  overlay: "The seat panel, the replay bar",
  shell: "The title menu, pause menu and showroom",
  prompt: "Pairing, seat, stall and triple screen prompts, the sound hint",
  menu: "Settings, setup, career, the HUD layout editor, the compile cover",
  results: "The podium, the pre-race show, now playing, the car rule notice",
  loading: "The loading screen",
  broadcast: "A broadcast feed's card between races",
  notice: "Dialogs and errors that must sit over everything",
};
const TIERS = Object.keys(Z) as ZTier[];

function Caption({ children }: { children: React.ReactNode }) {
  return <p className="lc-hint">{children}</p>;
}

/** A dot that crosses its track with one duration and curve each time the section runs */
function Track({ duration, ease, on }: { duration: DurationToken; ease: EaseToken; on: boolean }) {
  return (
    <div className="relative h-3 w-full rounded-full bg-lc-line">
      <div
        className={cx(
          "absolute inset-y-0 left-0 w-[calc(100%-0.75rem)] transition-transform motion-reduce:transition-none",
          DURATION[duration],
          EASE[ease],
          on && "translate-x-full",
        )}
      >
        <span className="block size-3 rounded-full bg-lc-volt" />
      </div>
    </div>
  );
}

/** The value each tier really has in the page's CSS, read after mount */
function useTierValues(): Partial<Record<ZTier, string>> {
  const [values, setValues] = useState<Partial<Record<ZTier, string>>>({});
  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    setValues(Object.fromEntries(TIERS.map((t) => [t, style.getPropertyValue(`--z-lc-${t}`).trim()])));
  }, []);
  return values;
}

export function TokensSection() {
  const [on, setOn] = useState(false);
  const tiers = useTierValues();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="kit-tokens">
      <div className="flex flex-col gap-2">
        <h2 id="kit-tokens" className="lc-h2 text-lc-chalk">
          Tokens
        </h2>
        <p className="lc-hint max-w-2xl">
          The scales every part builds on: motion, scrims, size roles and layers. Each lives once in globals.css and is
          named in styles.ts (DURATION, EASE, SCRIM, Z) and docs/DESIGN.md.
        </p>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className={`${CARD} flex flex-col gap-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h3 className="lc-h3">Durations</h3>
              <Caption>Every duration on the enter curve. Reduced motion stops the dots.</Caption>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setOn((v) => !v)}>
              {on ? "Back" : "Run"}
            </Button>
          </div>
          {(Object.keys(DURATION) as DurationToken[]).map((d) => (
            <div key={d} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="lc-row-label">
                  {d} <span className="lc-data text-lc-fog">{DURATION_MS[d]} ms</span>
                </span>
                <span className="lc-data text-lc-slate">{DURATION[d]}</span>
              </div>
              <Track duration={d} ease="enter" on={on} />
              <Caption>{DURATION_USE[d]}</Caption>
            </div>
          ))}
        </div>

        <div className={`${CARD} flex flex-col gap-4`}>
          <div className="flex flex-col gap-1">
            <h3 className="lc-h3">Curves</h3>
            <Caption>Each curve at slow (300 ms), so the difference shows. Run moves them with the durations.</Caption>
          </div>
          {CURVES.map((c) => (
            <div key={c.token} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="lc-row-label">{c.title}</span>
                <span className="lc-data text-lc-slate">{EASE[c.token]}</span>
              </div>
              <Track duration="slow" ease={c.token} on={on} />
              <Caption>{c.spec}</Caption>
            </div>
          ))}
        </div>
      </div>

      <div className={`${CARD} flex flex-col gap-4`}>
        <div className="flex flex-col gap-1">
          <h3 className="lc-h3">Scrims</h3>
          <Caption>Two levels, each with its blur. Take one rather than a hand-picked dim and blur.</Caption>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {SCRIMS.map((s) => (
            <figure key={s.token} className="flex flex-col gap-2">
              <div className="relative isolate h-44 overflow-hidden rounded-lc-tile bg-linear-to-br from-lc-azure via-lc-volt-dim to-lc-crimson">
                <p aria-hidden className="lc-h2 absolute inset-x-4 top-4 text-lc-chalk">
                  Lap 12 / 20
                </p>
                <div className={cx("absolute inset-0 flex items-center justify-center", SCRIM[s.token])}>
                  <span className="lc-row-label">{s.title}</span>
                </div>
              </div>
              <figcaption className="lc-hint">{s.spec}</figcaption>
            </figure>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className={`${CARD} flex flex-col gap-4`}>
          <div className="flex flex-col gap-1">
            <h3 className="lc-h3">Size roles</h3>
            <Caption>A size and a default line height, nothing else. A leading-* on the same element wins over the default.</Caption>
          </div>
          {SIZE_ROLES.map((r) => (
            <div key={r.cls} className="flex flex-col gap-0.5 border-t border-lc-line pt-3 first:border-t-0 first:pt-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="lc-row-label">{r.title}</span>
                <span className="lc-data text-lc-slate">
                  {r.cls}, {r.spec}
                </span>
              </div>
              <p className={cx(r.cls, "m-0 max-w-md text-lc-fog")}>
                Best lap 1:42.381, three tenths up on the field. The next session starts when every car is in the pit lane.
              </p>
            </div>
          ))}
        </div>

        <div className={`${CARD} flex flex-col gap-4`}>
          <div className="flex flex-col gap-1">
            <h3 className="lc-h3">Layers</h3>
            <Caption>Lowest first, with the value the page really has. A raw z only orders siblings inside one part.</Caption>
          </div>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {TIERS.map((t) => (
              <li key={t} className="grid grid-cols-[6.5rem_2.5rem_minmax(0,1fr)] items-baseline gap-3">
                <span className="lc-row-label">{t}</span>
                <span className="lc-data text-lc-fog">{tiers[t] ?? ""}</span>
                <span className="lc-hint">{Z_USE[t]}</span>
              </li>
            ))}
          </ol>
          {/*
           * Each chip takes its tier and the highest comes first in the page, so only the tiers can put the higher one
           * on top (overlay and shell share 40, so there the page order decides)
           */}
          <div aria-hidden className="relative isolate h-28">
            {TIERS.map((t, i) => ({ t, i }))
              .reverse()
              .map(({ t, i }) => (
                <span
                  key={t}
                  className={cx(
                    "lc-chip-text absolute inline-flex h-8 items-center rounded-full border border-lc-keyline bg-lc-titanium px-3 text-lc-chalk shadow-lc-pop",
                    Z[t],
                  )}
                  style={{ left: `${i * 6.5}%`, top: `${(i % 3) * 1}rem` }}
                >
                  {t}
                </span>
              ))}
          </div>
        </div>
      </div>
    </section>
  );
}
