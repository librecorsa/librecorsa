"use client";

import { RaceNotice } from "./RaceNotice";

import { useHudCue } from "./hot-hud";
import React, { useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { LowFuelWatch, raceLapsToGo } from "@/lib/sim/low-fuel";
import { useFuelPerLap } from "./styles/third-party-parts";

/**
 * The low-fuel warning at the top centre, in every layout (only TinyPedal's flag widget said it before): "Low fuel"
 * for a few seconds as the fuel on board falls under 1.5 laps of the car's measured use, and "Fuel critical" under
 * half a lap, each once per crossing (`LowFuelWatch`). Nothing on a car that burns no fuel, before a lap has been
 * measured (the run's fuel per lap, `useFuelPerLap`), or when the fuel covers the race's laps to go.
 */
export const LowFuelNotice: React.FC<{
  t: CarTelemetry;
  /** False where the HUD is not the driver's (a replay, watching) */
  active: boolean;
  /** One slim line, no laps left (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ t, active, compact = false }) => {
  const perLapKg = useFuelPerLap();
  const tx = useTranslations("hud.lowFuelNotice");
  const L = useMemo(() => ({ low: tx("low"), critical: tx("critical") }), [tx]);
  const watchRef = useRef<LowFuelWatch | null>(null);
  watchRef.current ??= new LowFuelWatch();
  const watch = watchRef.current;
  const update = (t: CarTelemetry) => watch.update({
    nowMs: performance.now(),
    fuelKg: t.fuelKg,
    perLapKg,
    lapsToGo: raceLapsToGo(t.race, t.trackProgress),
    runId: t.runId,
    active: active && !t.race?.spectating && t.race?.phase !== "finished",
  });
  // The critical threshold can replace a low warning before its timeout.
  const notice = useHudCue(t, update, (sample) => sample, (a, b) => a?.level === b?.level && a?.lapsLeft === b?.lapsLeft);
  const critical = notice?.level === "critical";
  const lapsText = useMemo(() => (notice ? tx("lapsLeft", { laps: notice.lapsLeft.toFixed(1) }) : ""), [tx, notice?.lapsLeft]);
  if (!notice) return null;
  return <RaceNotice urgent compact={compact} tone={critical ? "loss" : "caution"} icon="fuel" text={L[notice.level]} detail={lapsText} />;
};
