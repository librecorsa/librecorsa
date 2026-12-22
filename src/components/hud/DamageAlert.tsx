"use client";

import { RaceNotice } from "./RaceNotice";

import React, { useEffect, useRef, useState } from "react";
import type { PlayerDamageStatus } from "@/types/f1";
import { createDamageAlertTracker, detectDamageAlert, type DamageAlertEvent, type DamageAlertTrackerState } from "@/lib/sim/car-damage";
import type { CarClassCode } from "@/components/ui/badges/class-colors";
import { formatDamageAlert } from "./damage-words";

/** How long a damage alert stays up (ms) */
export const DAMAGE_ALERT_HOLD_MS = 4000;

/**
 * The newest damage that changes how the car drives, for `DAMAGE_ALERT_HOLD_MS`; null otherwise. Damage the HUD finds
 * already there when it mounts (a layout switch mid-race) is not called out again; a new run or a repaired car clears
 * the alert. While `suppressed` (the start lights, the layout editor) damage is followed but not called out.
 */
export function useDamageAlert(damage: PlayerDamageStatus | undefined, runId: number, suppressed = false): DamageAlertEvent | null {
  const trackerRef = useRef<DamageAlertTrackerState | null>(null);
  const runIdRef = useRef(runId);
  const [alert, setAlert] = useState<DamageAlertEvent | null>(null);

  useEffect(() => {
    trackerRef.current ??= createDamageAlertTracker();
    const event = detectDamageAlert(damage, performance.now(), trackerRef.current);
    if (runIdRef.current !== runId || !damage) {
      runIdRef.current = runId;
      setAlert(null);
    }
    if (event && !suppressed) setAlert(event);
  }, [damage, runId, suppressed]);

  const seq = alert?.seq;
  useEffect(() => {
    if (seq === undefined) return;
    const id = window.setTimeout(() => setAlert((cur) => (cur?.seq === seq ? null : cur)), DAMAGE_ALERT_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [seq]);

  return suppressed ? null : alert;
}

/**
 * The damage alert at the top middle of the screen: what broke and how much damage the car has. The third-party layouts draw it in their own skin.
 */
export const DamageAlert: React.FC<{ event: DamageAlertEvent | null; carClass: CarClassCode }> = ({ event, carClass }) => {
  if (!event) return null;
  const copy = formatDamageAlert(event, carClass);
  const critical = event.severity === "critical";

  return (
    <RaceNotice key={event.seq} damage={event.kind} urgent tone={critical ? "loss" : "caution"}
      icon={copy.icon} text={copy.text} detail={copy.detail} />
  );
};
