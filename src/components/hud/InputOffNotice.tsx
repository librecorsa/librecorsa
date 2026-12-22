"use client";

import { RaceNotice } from "./RaceNotice";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { InputOffNotice as Notice } from "@/lib/input/input-off-notice";

/**
 * "Free camera · Steering and pedals are off · F7 to return" and "Autopilot · Press a pedal to take over" at the top
 * centre with race control's notices, for as long as the car is not taking the player's steering and pedals
 * (`inputOffNotice`, #432). It always shows, whatever the "Race messages" setting: without it a wheel that stops
 * steering looks broken.
 */
export const InputOffNotice: React.FC<{
  notice: Notice | null;
  /** One slim line: the title and the control alone (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ notice, compact = false }) => {
  const tx = useTranslations("hud.inputOffNotice");
  const reason = notice?.reason;
  const kind = notice?.control.kind;
  const label = notice && (notice.control.kind === "key" || notice.control.kind === "button") ? notice.control.label : "";
  const L = useMemo(() => {
    if (!reason || !kind) return null;
    const how =
      reason === "freeCamera"
        ? kind === "menu"
          ? tx("freeCameraMenu")
          : tx("freeCameraPress", { control: label })
        : kind === "pedal"
          ? tx("autopilotPedal")
          : tx("autopilotPress", { control: label });
    return {
      title: tx(reason),
      detail: reason === "freeCamera" ? tx("freeCameraDetail", { how }) : tx("autopilotDetail", { how }),
      how,
    };
  }, [tx, reason, kind, label]);
  if (!L) return null;
  return (
    <RaceNotice compact={compact} tone="caution" icon={reason === "freeCamera" ? "camera" : "warning"}
      label={L.title} text={compact ? L.how : L.detail} />
  );
};
