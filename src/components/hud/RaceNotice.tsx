"use client";

import React from "react";
import { FlagIcon, type FlagKind } from "@/components/ui/badges/FlagIcon";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { SkinBanner, type SkinTone, useHudSkin } from "./styles/third-party-skin";
import styles from "./RaceNotice.module.css";

export interface RaceNoticeProps {
  tone: SkinTone;
  icon?: IconName;
  flag?: FlagKind;
  /** A condition the driver needs to know in addition to the instruction, e.g. VSC. */
  label?: string;
  text: string;
  detail?: string;
  /** Changing numbers live outside the announcement. A running clock mustn't repeat the call every tick. */
  readout?: React.ReactNode;
  progress?: number;
  compact?: boolean;
  urgent?: boolean;
  /** A fixed announcement for an instruction with a moving target, e.g. time to give back. */
  announcement?: string;
  damage?: string;
}

/** One call, one instruction. Shared between the phone, the built-in desktop HUDs and the themed layouts. */
export function RaceNotice({
  tone, icon, flag, label, text, detail, readout, progress, compact, urgent, announcement, damage,
}: RaceNoticeProps) {
  const skin = useHudSkin();
  const body = (
    <>
      <span className={styles.signal} aria-hidden>
        {flag ? <FlagIcon flag={flag} size={22} /> : icon ? <Icon name={icon} size="md" /> : null}
      </span>
      <div className={styles.copy} dir="auto">
        <div role={urgent ? "alert" : "status"} aria-atomic="true">
          {label && label !== text ? <strong className={styles.label}>{label}</strong> : null}
          {announcement ? <span className="sr-only">{announcement}</span> : null}
          {!announcement && <span className={styles.text}>{text}</span>}
          {!compact && detail && detail !== text && detail !== label ? <span className={styles.detail}>{detail}</span> : null}
        </div>
        {announcement && <span className={styles.text} aria-live="off">{text}</span>}
      </div>
      {readout ? <span className={`lc-data ${styles.readout}`} aria-live="off">{readout}</span> : null}
      {!compact && progress !== undefined ? (
        <span aria-hidden className={styles.progress}>
          <span style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress))})` }} />
        </span>
      ) : null}
    </>
  );
  const attrs = {
    "data-race-notice": tone,
    "data-compact": compact || undefined,
    "data-damage-alert": damage,
  };
  return skin ? (
    <SkinBanner tone={tone} cut="sm" className={styles.notice} {...attrs}>{body}</SkinBanner>
  ) : (
    <div className={`${styles.notice} ${styles.surface}`} {...attrs}>{body}</div>
  );
}
