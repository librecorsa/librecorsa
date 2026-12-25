"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { RaceControlFeedMessage, RaceStatus } from "@/types/f1";
import { FLAGS } from "@/components/ui/badges/FlagIcon";
import { localizeRaceControlMessage, type RaceControlTranslate } from "./race-control-i18n";
import { firstFeedMessage, flagChipShown, type RaceMessagesMode } from "./race-messages";
import { RaceNotice, type RaceNoticeProps } from "./RaceNotice";
import { useHudSkin } from "./styles/third-party-skin";

type Kind = RaceControlFeedMessage["kind"];
const CALL: Record<Kind, Pick<RaceNoticeProps, "tone" | "icon" | "flag" | "urgent">> = {
  investigation: { tone: "caution", icon: "search", urgent: true },
  penalty: { tone: "loss", icon: "penalty", urgent: true },
  nfa: { tone: "default", icon: "info" },
  retired: { tone: "loss", icon: "damage", urgent: true },
  info: { tone: "info", icon: "info" },
  warning: { tone: "caution", icon: "warning", urgent: true },
  yellow: { tone: "caution", flag: "yellow", urgent: true },
  green: { tone: "gain", flag: "green" },
};

export const RaceIncidentFeed: React.FC<{
  messages: RaceControlFeedMessage[] | undefined;
  yellow?: boolean;
  doubleYellow?: boolean;
  blueFlag?: string;
  blueFlagWarn?: boolean;
  lappedAhead?: string;
  vsc?: RaceStatus["vsc"];
  compact?: boolean;
  show?: RaceMessagesMode;
}> = ({ messages, yellow, doubleYellow, blueFlag, blueFlagWarn, lappedAhead, vsc, compact = false, show = "all" }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.raceIncidentFeed");
  const txMsg = useTranslations("hud.raceIncidentFeed.messages");
  const translate = useMemo<RaceControlTranslate>(() => (key, values) => txMsg(key, values), [txMsg]);
  const latest = firstFeedMessage(messages, show);
  const localized = useMemo(() => latest && localizeRaceControlMessage(latest, translate), [latest?.text, latest?.detail, translate]);
  const words = useMemo(() => ({
    vsc: tx("vsc.tag"), ending: tx("vsc.ending"), slow: tx("vsc.slowDown"),
    target: tx("vsc.slowToTarget"), green: tx("vsc.prepareForGreen"), hold: tx("vsc.noOvertaking"),
    doubleYellow: tx("flag.doubleYellowCue"), yellow: tx("flag.yellowCue"),
    lapped: tx("flag.lappedAhead"), investigation: tx("calls.investigation"),
  }), [tx]);
  const blue = useMemo(() => blueFlag ? tx(blueFlagWarn ? "flag.yieldNow" : "flag.letThrough", { code: blueFlag }) : "",
    [tx, blueFlag, blueFlagWarn]);

  // A standing instruction stays visible during an unrelated decision. Blocks has its own permanent flag row.
  let standing: React.ReactNode = null;
  let covered = false;
  if (skin !== "blocks") {
    if (vsc) {
      const danger = vsc.deltaS < -0.5;
      const ending = vsc.phase === "ending";
      const cue = danger ? words.slow : vsc.graceS > 0 ? words.target : ending ? words.green : words.hold;
      covered = latest?.kind === "yellow" && (latest.text === "Virtual Safety Car" || latest.text === "VSC ending");
      standing = (
        <RaceNotice compact={compact} tone={danger ? "loss" : "caution"} flag="doubleYellow" urgent={danger}
          label={ending ? words.ending : words.vsc} text={cue}
          readout={<span className={vsc.deltaS < 0 ? "text-lc-loss" : "text-lc-gain"}>
            {vsc.deltaS < 0 ? "−" : "+"}{Math.abs(vsc.deltaS).toFixed(2)}s
          </span>}
        />
      );
    } else if ((doubleYellow || yellow) && flagChipShown(doubleYellow ? "doubleYellow" : "yellow", show)) {
      const flag = doubleYellow ? "doubleYellow" : "yellow";
      covered = latest?.kind === "yellow";
      standing = (
        <RaceNotice compact={compact} tone="caution" flag={flag} urgent label={FLAGS[flag].label}
          text={words[flag]} detail={covered ? localized?.detail : undefined} />
      );
    } else if (blueFlag) {
      covered = latest?.kind === "warning" && latest.text === "Blue flag warning";
      standing = <RaceNotice compact={compact} tone="info" flag="blue" urgent={blueFlagWarn} label={compact ? tx("flag.blue") : FLAGS.blue.label} text={blue} />;
    } else if (!latest && lappedAhead && flagChipShown("lappedAhead", show)) {
      standing = <RaceNotice compact={compact} tone="info" icon="overtake" text={words.lapped} readout={lappedAhead} />;
    }
  }
  if (!latest || !localized || covered) return standing;
  const investigation = latest.kind === "investigation";
  return (
    <>
      {standing}
      <RaceNotice
        key={latest.id}
        {...CALL[latest.kind]}
        flag={latest.kind === "yellow" && latest.text === "Double yellow" ? "doubleYellow" : CALL[latest.kind].flag}
        compact={compact}
        label={investigation && (compact || !localized.detail) ? words.investigation : undefined}
        text={localized.text}
        detail={localized.detail}
      />
    </>
  );
};
