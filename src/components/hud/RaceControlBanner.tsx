"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { RaceStatus, TrackLimitsStatus } from "@/types/f1";
import { RaceNotice, type RaceNoticeProps } from "./RaceNotice";
import { useHudSkin } from "./styles/third-party-skin";
import { offTrackNoteShown, trackLimitsCallShown, type RaceMessagesMode } from "./race-messages";

type MessageKind = NonNullable<TrackLimitsStatus["message"]>["kind"];

/** The steward already supplies the localized decision, including any penalty or warning count. */
const DECISIONS: Record<MessageKind, Pick<RaceNoticeProps, "tone" | "icon" | "flag" | "urgent">> = {
  warning: { tone: "caution", icon: "warning", urgent: true },
  final_warning: { tone: "caution", flag: "blackWhite", urgent: true },
  penalty: { tone: "loss", icon: "penalty", urgent: true },
  disqualified: { tone: "loss", flag: "black", urgent: true },
  lap_invalid: { tone: "loss", icon: "trackLimits", urgent: true },
  cleared: { tone: "gain", icon: "success" },
  no_advantage: { tone: "default", icon: "info" },
};

function Meter({ status }: { status: TrackLimitsStatus }) {
  const tx = useTranslations("hud.raceControlBanner");
  const { ladder, warnings, strikesPerPenalty } = status;
  if (strikesPerPenalty <= 0) return null;
  if (ladder?.scoring === "weighted_pts") {
    const points = warnings.toFixed(2);
    return (
      <span className="text-lc-caution" aria-label={tx("pointsMeter", { points, allowed: ladder.pointsAllowed })}>
        {points}/{ladder.pointsAllowed.toFixed(1)}
      </span>
    );
  }
  return (
    <span className="inline-flex gap-0.5" role="img" aria-label={tx("warningsMeter", { count: warnings, total: strikesPerPenalty })}>
      {Array.from({ length: strikesPerPenalty }, (_, i) => (
        <span key={i} className={`h-2.5 w-1.5 -skew-x-12 ${i < Math.floor(warnings) ? "bg-lc-caution" : "inset-ring inset-ring-white/50"}`} />
      ))}
    </span>
  );
}

const METERED: readonly MessageKind[] = ["warning", "final_warning", "penalty"];

export const RaceControlBanner: React.FC<{
  status: TrackLimitsStatus | undefined;
  offTrack: boolean;
  race: boolean;
  yellow?: boolean;
  yellowGiveBack?: RaceStatus["giveBack"];
  compact?: boolean;
  show?: RaceMessagesMode;
}> = ({ status, offTrack, race, yellow, yellowGiveBack, compact = false, show = "all" }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.raceControlBanner");
  const L = useMemo(() => ({
    finalWarning: tx("decisions.finalWarning"),
    slowDown: tx("giveBack.slowDown"),
    underYellow: tx("giveBack.underYellow"),
    illegalOvertake: tx("giveBack.illegalOvertake"),
    giveBackTrackLimits: tx("giveBack.trackLimits"),
    trackLimits: tx("offTrack.trackLimits"),
    offTrack: tx("offTrack.offTrack"),
    underReview: tx("offTrack.underReview"),
  }), [tx]);
  const tlPending = status?.pending;
  const msg = status?.message;
  const pending =
    tlPending?.stage === "give_back" || !yellowGiveBack
      ? tlPending
      : { stage: "give_back" as const, gainS: null, giveBackPosition: null, progress: yellowGiveBack.progress, remainingS: yellowGiveBack.remainingS };
  const yellowPass = pending !== tlPending && yellowGiveBack ? yellowGiveBack : null;

  // An outstanding instruction takes precedence over the previous decision, including under Penalties only.
  if (pending && pending.stage === "give_back") {
    const position = pending.giveBackPosition ?? null;
    const text = yellowPass ? tx("giveBack.toCar", { code: yellowPass.code })
      : position !== null ? tx("giveBack.dropTo", { position })
      : pending.gainS !== null ? tx("giveBack.time", { seconds: pending.gainS.toFixed(2) })
      : L.slowDown;
    return (
      <RaceNotice
        urgent
        compact={compact}
        tone="caution"
        flag={yellowPass ? yellowPass.double ? "doubleYellow" : "yellow" : undefined}
        icon={position !== null ? "overtake" : "trackLimits"}
        text={text}
        announcement={position === null && pending.gainS !== null ? L.slowDown : undefined}
        detail={yellowPass ? L.underYellow : position !== null ? L.illegalOvertake : L.giveBackTrackLimits}
        readout={`${pending.remainingS.toFixed(1)} s`}
        progress={pending.progress}
      />
    );
  }

  if (msg && trackLimitsCallShown(msg.kind, show)) {
    if (skin === "blocks" && !yellow && msg.kind === "lap_invalid" && !msg.detail) return null;
    return (
      <RaceNotice
        key={msg.atMs}
        {...DECISIONS[msg.kind]}
        compact={compact}
        label={msg.kind === "final_warning" ? L.finalWarning : undefined}
        text={msg.text}
        detail={msg.detail}
        readout={race && status && METERED.includes(msg.kind) ? <Meter status={status} /> : null}
      />
    );
  }

  if ((offTrack || (pending && pending.stage !== "off")) && offTrackNoteShown(show)) {
    if (skin === "blocks" && !yellow && offTrack && (!pending || pending.stage === "off")) return null;
    return (
      <RaceNotice
        tone="caution"
        compact={compact}
        icon="trackLimits"
        label={L.trackLimits}
        text={offTrack ? L.offTrack : L.underReview}
        readout={race && status ? <Meter status={status} /> : null}
      />
    );
  }
  return null;
};
