"use client";

import { RaceNotice } from "./RaceNotice";

import { useHudCue } from "./hot-hud";
import React, { useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { RaceStatus } from "@/types/f1";
import { FinalLapCue, finalLapState } from "@/lib/broadcast/final-lap";

/**
 * The race's last lap, called at the top centre with race control's notices for a few seconds as the leader starts it
 * (`FinalLapCue`), in every layout: the white flag and the final-lap call.
 * The lap counters say when the player is on their own last lap, and stay lit through it (`onFinalLap`,
 * `FINAL_LAP_TONE`).
 */
export const FinalLapNotice: React.FC<{
  race: RaceStatus | undefined;
  /** Shown whenever the race is on its last lap, whatever the timing (the HUD test page's still frame) */
  hold?: boolean;
}> = ({ race, hold = false }) => {
  const tx = useTranslations("hud.finalLapNotice");
  const title = useMemo(() => tx("title"), [tx]);
  const cueRef = useRef<FinalLapCue | null>(null);
  cueRef.current ??= new FinalLapCue();
  const cue = cueRef.current;
  const shown = useHudCue(race, (r) => hold ? finalLapState(r).race : cue.update(r, performance.now()), (t) => t.race);
  if (!shown) return null;
  return <RaceNotice tone="default" flag="white" text={title} />;
};
