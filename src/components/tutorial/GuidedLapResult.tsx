"use client";

import React, { useEffect, useId, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui";
import { Overlay } from "@/components/ui/Overlay";
import { cx } from "@/components/ui/styles";
import { formatLapTime } from "../hud/hud-format";
import type { LessonResult } from "./useGuidedLap";

/** A press meant for the car as it crosses the line is not one on the card that just came up under it (ms) */
const ARMED_AFTER_MS = 700;

/**
 * After the guided lap: the time against the target, and where to go next. Over the paused drive in the pause menu's
 * place; Esc or B leaves the player with that menu
 */
export function GuidedLapResult({
  result,
  ownCircuit,
  onAgain,
  onRace,
  onOwnCircuit,
  onMenu,
  onClose,
}: {
  result: LessonResult;
  /** The player's own circuit by name, when the lesson was taken to another */
  ownCircuit: string | null;
  onAgain: () => void;
  onRace: () => void;
  onOwnCircuit: () => void;
  onMenu: () => void;
  onClose: () => void;
}) {
  const tx = useTranslations("hud.guidedLap");
  const titleId = useId();
  const bodyId = useId();
  const upSince = useRef(Infinity);
  useEffect(() => {
    upSince.current = performance.now();
  }, []);
  const armed = (run: () => void) => () => {
    if (performance.now() - upSince.current >= ARMED_AFTER_MS) run();
  };
  const beaten = result.valid && result.targetMs !== null && result.timeMs <= result.targetMs;
  const next = [
    { id: "again", label: tx("again"), run: onAgain },
    { id: "race", label: tx("race"), run: onRace },
    ...(ownCircuit !== null ? [{ id: "own", label: tx("ownCircuit", { circuit: ownCircuit }), run: onOwnCircuit }] : []),
    { id: "menu", label: tx("menu"), run: onMenu },
  ];
  // What they had asked for before the lesson leads
  const lead = result.race ? "race" : ownCircuit !== null ? "own" : "again";
  next.sort((a, b) => Number(b.id === lead) - Number(a.id === lead));
  return (
    <Overlay
      open
      onDismiss={armed(onClose)}
      dismissOnBackdrop={false}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="lc-glass flex max-h-full w-full max-w-[26rem] [backdrop-filter:none] flex-col gap-5 overflow-y-auto rounded-lc-sheet p-6 text-lc-chalk shadow-lc-sheet phone:gap-3.5 phone:p-4"
    >
      <div className="flex flex-col gap-3 phone:gap-2">
        <h2 id={titleId} className="lc-h2">
          {tx(beaten ? "beatenTitle" : "lapTitle")}
        </h2>
        <p className="m-0 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className={cx("lc-data text-[32px] leading-none font-bold phone:text-lc-panel", beaten ? "text-lc-gain" : "text-lc-chalk")}>{formatLapTime(result.timeMs)}</span>
          {result.targetMs !== null ? <span className="lc-data text-lc-ui text-lc-slate">{tx("target", { time: formatLapTime(result.targetMs) })}</span> : null}
        </p>
        <p id={bodyId} className="lc-body m-0">
          {tx(beaten ? "beatenBody" : result.valid ? "missedBody" : "invalidBody")}
        </p>
      </div>
      <div className="grid gap-2 phone:landscape:grid-cols-2">
        {next.map(({ id, label, run }, i) => (
          <Button key={id} block className={id === "own" ? "phone:landscape:col-span-2" : undefined} variant={i === 0 ? "primary" : "secondary"} data-nav-default={i === 0 ? "" : undefined} onClick={armed(run)}>
            {label}
          </Button>
        ))}
      </div>
    </Overlay>
  );
}
