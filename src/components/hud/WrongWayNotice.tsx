"use client";

import { RaceNotice } from "./RaceNotice";

import { useHudCue } from "./hot-hud";
import React, { useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { WrongWayDetector, wrongWayJudged } from "@/lib/sim/wrong-way";

/**
 * "Wrong way · Turn around" at the top centre with race control's notices, outside an online race: up once the car has
 * been driven backwards round the lap for two seconds (`WrongWayDetector`), gone as soon as it goes the right way.
 * It always shows, whatever the "Race messages" setting: it is a warning, not a note.
 */
export const WrongWayNotice: React.FC<{
  t: CarTelemetry;
  lapLengthM: number;
  /** False where the HUD is not the driver's (a replay, watching) or the course has no lap to go round (point to point) */
  active: boolean;
  /** One slim line, no detail (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ t, lapLengthM, active, compact = false }) => {
  const tx = useTranslations("game.raceControl");
  const L = useMemo(() => ({ title: tx("wrongWay"), detail: tx("wrongWayDetail") }), [tx]);
  const detectorRef = useRef<WrongWayDetector | null>(null);
  detectorRef.current ??= new WrongWayDetector();
  const detector = detectorRef.current;
  const shown = useHudCue(t, (t) => detector.update({
    nowMs: performance.now(),
    lapDistM: t.trackDistanceM,
    lapLengthM,
    speedMs: t.speedMs,
    onRoad: !t.offTrack && !t.pitLane,
    active: active && wrongWayJudged(t),
    runId: t.runId,
  }), (sample) => sample);
  if (!shown) return null;
  return <RaceNotice urgent compact={compact} tone="loss" icon="warning" text={L.title} detail={L.detail} />;
};
