"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { RaceStatus } from "@/types/f1";
import { RaceNotice } from "./RaceNotice";

/** Private-room flags and outstanding stops. The VSC is shown with its live delta by RaceIncidentFeed. */
export const RaceFlagBanner: React.FC<{ race: RaceStatus; speedKmh: number; compact?: boolean }> = ({ race, speedKmh, compact }) => {
  const tx = useTranslations("hud.raceFlag");
  const flag = race.raceFlag;
  const serve = race.toServe;
  return (
    <>
      {flag && flag.kind !== "vsc" && flag.kind !== "green" ? (
        <RaceNotice
          compact={compact}
          urgent={flag.speeding || flag.kind === "red"}
          tone={flag.speeding || flag.kind === "red" ? "loss" : flag.kind === "fcy" ? "caution" : "default"}
          flag={flag.kind === "fcy" ? "doubleYellow" : flag.kind}
          label={tx(flag.kind)}
          text={flag.ending ? tx("greenIn", { seconds: Math.ceil(flag.greenInS ?? 0) })
            : flag.kind === "chequered" ? tx("chequeredDetail", { laps: flag.laps ?? 0 })
            : tx(flag.kind === "red" ? "redDetail" : "fcyDetail", { kmh: flag.limitKmh ?? 80 })}
          readout={flag.limitKmh !== undefined && flag.kind !== "chequered" ? (
            <span className={flag.speeding ? "text-lc-loss" : "text-lc-gain"}>
              {tx("speed", { kmh: Math.round(speedKmh), limit: flag.limitKmh })}
            </span>
          ) : null}
        />
      ) : null}
      {serve ? (
        <RaceNotice
          compact={compact}
          urgent
          tone="caution"
          icon="pitLane"
          label={serve.kind === "drive_through" ? tx("driveThrough") : tx("stopGo", { seconds: serve.seconds ?? 0 })}
          text={(serve.lapsLeft > 0 ? tx("lapsLeft", { laps: serve.lapsLeft }) : tx("thisLap")) +
            (serve.more ? ` · ${tx("more", { count: serve.more })}` : "")}
        />
      ) : null}
    </>
  );
};
