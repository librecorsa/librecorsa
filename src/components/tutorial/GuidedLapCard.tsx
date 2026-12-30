"use client";

import React, { useEffect } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui";
import { cx } from "@/components/ui/styles";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { LESSON_STEPS } from "@/lib/tutorial/guided-lap";
import { lessonAids, lessonControls, type LessonControl, type LessonControls } from "@/lib/tutorial/lesson-controls";
import { lessonLine } from "@/lib/tutorial/lesson-line";
import { formatLapTime, HUD_GLASS } from "../hud/hud-format";
import { usePhoneLayout } from "../hud/styles/PhoneHud";
import { SkinBanner, useHudSkin } from "../hud/styles/third-party-skin";
import { ControlChip, controlText } from "./ControlChip";
import type { LessonResult, LessonView } from "./useGuidedLap";

interface Words {
  /** The control asked for, drawn in front of the words */
  control: LessonControl | null;
  text: string;
  hint?: string;
  /** The control the second line is about */
  hintControl?: LessonControl | null;
  tone?: "now" | "note";
  /** The way back is this card's own button (touch has no control for it) */
  restartButton?: boolean;
}

type Tx = ReturnType<typeof useTranslations<"hud.guidedLap">>;

/** The one thing to do now. What went wrong comes first; the second line only where the first was not enough */
function wordsOf(view: LessonView, c: LessonControls, aids: ReturnType<typeof lessonAids>, tx: Tx): Words {
  if (view.note !== null) return { control: null, text: tx(`note.${view.note}`), tone: "note" };
  const more = view.hint === 1;
  const turn = tx(view.side > 0 ? "turnRight" : "turnLeft");
  switch (view.step) {
    case "throttle":
      if (aids.throttle) return { control: null, text: tx("throttleAuto") };
      return { control: c.throttle, text: tx("throttle"), ...(more ? { hint: tx("throttleHint") } : c.gearUp ? { hint: tx("shiftUp"), hintControl: c.gearUp } : null) };
    case "brake":
      if (aids.brake) return { control: null, text: tx("brakeAuto") };
      return view.now ? { control: c.brake, text: tx("brakeNow"), tone: "now" } : { control: c.brake, text: tx("brake"), hint: more ? tx("brakeHint") : undefined };
    case "turn":
      return { control: c.steer, text: turn, hint: more ? tx("turnHint") : undefined };
    case "power":
      if (aids.throttle) return { control: c.steer, text: tx("powerAuto") };
      return { control: c.throttle, text: tx("power"), hint: more ? tx("powerHint") : undefined };
    case "reset":
      return { control: c.restart, text: tx(c.restart ? "reset" : "resetButton"), restartButton: c.restart === null };
    default: {
      if (more && c.restart) return { control: c.restart, text: tx("trouble") };
      return { control: null, text: view.targetMs === null ? tx("lapNoTarget") : tx("lap", { time: formatLapTime(view.targetMs) }), restartButton: more };
    }
  }
}

/**
 * The guided first lap's instruction, at the top of the notice column in every HUD layout and with the HUD hidden: one
 * line with the control it asks for as the player has it bound, and the way out. Its state changes a few times a corner,
 * so it draws only then. It never takes the focus from driving
 */
export function GuidedLapCard({
  view,
  result,
  settings,
  onSkip,
  onRestart,
}: {
  view: LessonView | null;
  /** The timed lap, where no dialog can show it (a headset) */
  result: LessonResult | null;
  settings: PlayerSettings;
  onSkip: () => void;
  onRestart: () => void;
}) {
  const tx = useTranslations("hud.guidedLap");
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  // Key names as printed on this keyboard
  useKeyLayout();
  const controls = view && lessonControls(view.device, settings, view.side);
  const words: Words | null =
    view && controls
      ? wordsOf(view, controls, lessonAids(view.device, settings.touch), tx)
      : result
        ? { control: null, text: tx("lapDrivenIn", { time: formatLapTime(result.timeMs) }), hint: result.valid && result.targetMs !== null && result.timeMs <= result.targetMs ? tx("beatenTitle") : undefined }
        : null;
  const line = words ? [words.control ? controlText(words.control) : null, words.text].filter(Boolean).join(" · ") : null;
  useEffect(() => {
    lessonLine.set(line);
    return () => lessonLine.set(null);
  }, [line]);
  if (!words) return null;

  const at = view ? LESSON_STEPS.indexOf(view.step as (typeof LESSON_STEPS)[number]) : -1;
  // Once round is all there is to do, the card makes room for the road
  const slim = view === null || (view.step === "lap" && !words.restartButton && words.control === null);
  /** A phone's column has no room for the words beside two buttons: they go under them */
  const stacked = phone && words.restartButton === true;
  const button = cx("pointer-events-auto", stacked ? "px-1.5!" : phone && "px-2.5!");
  /** A press never keeps the focus: Space and Enter stay the car's */
  const press = (run: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    run();
  };
  const body = (
    <>
      <div role="status" aria-atomic="true" className={cx("flex min-w-0 flex-1 items-center", phone ? undefined : "gap-3.5", stacked && "basis-full")}>
        {words.control && !phone ? (
          <span className="mx-1 inline-flex min-w-8 shrink-0 scale-125 justify-center">
            <ControlChip control={words.control} />
          </span>
        ) : null}
        <span dir="auto" className="flex min-w-0 flex-col gap-0.5 text-start">
          <span
            className={cx(
              "leading-tight font-semibold text-pretty",
              phone ? "text-lc-ui" : "text-lc-tile",
              words.tone === "now" ? "text-lc-loss" : words.tone === "note" ? "text-lc-caution" : "text-lc-chalk",
            )}
          >
            {/* On a phone the control runs in the line: beside it a name as wide as "Throttle" leaves room for a word or two */}
            {words.control && phone ? (
              <span className="me-1.5 inline-flex align-middle">
                <ControlChip control={words.control} />
              </span>
            ) : null}
            {words.text}
          </span>
          {words.hint ? (
            <span className={cx("leading-tight font-medium text-pretty text-lc-fog", phone ? "text-lc-caption" : "text-lc-ui-sm")}>
              {words.hintControl ? (
                <span className="me-1.5 inline-flex align-middle">
                  <ControlChip control={words.hintControl} />
                </span>
              ) : null}
              {words.hint}
            </span>
          ) : null}
        </span>
      </div>
      {words.restartButton ? (
        <Button size="sm" variant="primary" tabIndex={-1} className={button} onClick={press(onRestart)}>
          {tx("restart")}
        </Button>
      ) : null}
      {controls ? (
        <Button size="sm" variant="secondary" tabIndex={-1} className={button} onClick={press(onSkip)}>
          {controls.skip ? (
            <span className="me-2 inline-flex">
              <ControlChip control={controls.skip} />
            </span>
          ) : null}
          {tx("skip")}
        </Button>
      ) : null}
      {at >= 0 ? (
        <span role="img" aria-label={tx("step", { step: at + 1, total: LESSON_STEPS.length })} className="absolute inset-x-0 bottom-0 flex h-0.75 gap-0.5">
          {LESSON_STEPS.map((step, i) => (
            <span key={step} className={cx("flex-1", i < at ? "bg-lc-fog" : i === at ? "bg-lc-volt" : "bg-white/15")} />
          ))}
        </span>
      ) : null}
    </>
  );
  const box = cx(
    "pointer-events-none relative flex max-w-full items-center overflow-hidden",
    phone ? "min-h-11 gap-2 py-1.5 pe-1.5 ps-3 pb-2" : "min-h-14 gap-4 py-2 pe-2.5 ps-4 pb-2.5",
    stacked && "flex-wrap justify-end gap-y-1.5",
    slim ? "w-max" : phone ? "w-[26rem]" : "w-[31rem]",
  );
  return skin !== null ? (
    <SkinBanner tone={words.tone === "now" ? "loss" : words.tone === "note" ? "caution" : "default"} cut="sm" className={box} data-guided-lap={view?.step ?? "result"}>
      {body}
    </SkinBanner>
  ) : (
    <div
      data-guided-lap={view?.step ?? "result"}
      className={cx(
        box,
        "rounded-lc-row inset-ring",
        words.tone === "now" ? "inset-ring-2 inset-ring-lc-loss" : words.tone === "note" ? "inset-ring-lc-caution/60" : "inset-ring-white/10",
        HUD_GLASS,
      )}
    >
      {body}
    </div>
  );
}
