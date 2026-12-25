"use client";

import React, { useMemo, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import { useUnits } from "@/lib/settings/ui-prefs";
import { DISTANCE_LABEL, HEIGHT_LABEL, SPEED_LABEL, distanceIn, heightIn, speedIn } from "@/lib/settings/units";
import type { SpeedUnit } from "@/lib/settings/player-settings";
import { sprintLive, streetHud, type SprintPanelState, type StreetNotice } from "@/lib/street-events/live";
import { HudReading } from "./hot-hud";
import { formatDeltaFit, formatLapTime } from "./hud-format";
import { RaceNotice } from "./RaceNotice";
import { SkinBanner, useHudSkin } from "./styles/third-party-skin";
import styles from "./StreetEventsHud.module.css";

/** Where road signs go over from feet to tenths of a mile */
const FEET_TO_MILES = 1000;

/** A way to go, in the player's unit: tens from a hundred up, fives below, so the number can be read at speed */
export function wayText(metres: number, unit: SpeedUnit): string {
  const way = heightIn(metres, unit);
  if (unit === "mph" && way >= FEET_TO_MILES) return `${distanceIn(metres / 1000, unit).toFixed(1)} ${DISTANCE_LABEL[unit]}`;
  const step = way >= 100 ? 10 : 5;
  return `${Math.round(way / step) * step} ${HEIGHT_LABEL[unit]}`;
}

/** A turn past this comes back on itself; none is drawn sharper than the other (degrees) */
const SHARP_DEG = 110;
const SHARPEST_DEG = 140;

/** The arrow of a turn by its angle (degrees, + right): up to the junction, then off the way the street goes */
const arrows = new Map<number, string>();
function arrowPath(deg: number): string {
  let path = arrows.get(deg);
  if (path === undefined) {
    // One that comes back on itself: the bend at the top and a longer arm, never down onto the way there
    const sharp = Math.abs(deg) > SHARP_DEG;
    const a = (Math.max(-SHARPEST_DEG, Math.min(SHARPEST_DEG, deg)) * Math.PI) / 180;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    // The bend a little to the other side, so every arrow fills its square
    const [x, y] = sharp ? [12 - Math.sign(deg) * 6, 4] : [12 - sin * 5.5, 7 + cos * (cos > 0 ? 6.5 : 2.5)];
    const arm = sharp ? 15 : 11;
    const [tx, ty] = [x + sin * arm, y - cos * arm];
    const barb = (turn: number) => {
      const b = a + (turn * Math.PI) / 180;
      return `${(tx + Math.sin(b) * 6.5).toFixed(2)} ${(ty - Math.cos(b) * 6.5).toFixed(2)}`;
    };
    path = `M${x.toFixed(2)} 22.5V${y.toFixed(2)}L${tx.toFixed(2)} ${ty.toFixed(2)}M${barb(142)}L${tx.toFixed(2)} ${ty.toFixed(2)}L${barb(-142)}`;
    arrows.set(deg, path);
  }
  return path;
}

/** A sprint under way: the next turn and how far it is, the clock with the best to beat, and the way left */
const SprintPanel: React.FC<{ state: SprintPanelState }> = ({ state }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.streetEvents");
  const unit = useUnits().speed;
  const { sprint, best, split } = state;
  const deltaS = split?.deltaS ?? null;
  const under = useMemo(() => {
    if (deltaS !== null) return formatDeltaFit(deltaS);
    return best ? tx("best", { value: formatLapTime(best.timeS * 1000) }) : sprint.name;
  }, [tx, deltaS, best, sprint]);
  const body = (
    <>
      <span className={styles.turn}>
        <svg viewBox="0 0 24 24" className={styles.arrow} aria-hidden>
          <HudReading as="path" fields={[{ to: "attr:d", read: () => arrowPath(sprintLive.turnDeg ?? 0) }]} />
        </svg>
        <HudReading className={`lc-data ${styles.turnWay}`} fields={[{ to: "text", read: () => (sprintLive.turnDeg === null ? "" : wayText(sprintLive.turnM, unit)) }]} />
      </span>
      <span className={styles.clock}>
        <HudReading className={`lc-data ${styles.time}`} fields={[{ to: "text", read: () => formatLapTime(Math.max(1, sprintLive.timeS * 1000)) }]} />
        <span className={`${deltaS === null ? "" : "lc-data"} ${styles.under}`} data-side={deltaS === null ? undefined : deltaS < 0 ? "ahead" : "behind"}>{under}</span>
      </span>
      <span className={styles.left}>
        <Icon name="chequered" size="xs" />
        <HudReading className="lc-data" fields={[{ to: "text", read: () => wayText(sprintLive.leftM, unit) }]} />
      </span>
      <span aria-hidden className={styles.progress}>
        <HudReading fields={[{ to: "style:transform", read: () => `scaleX(${Math.min(1, Math.max(0, 1 - sprintLive.leftM / sprint.lengthM)).toFixed(3)})` }]} />
      </span>
    </>
  );
  // Left to right in every language: the arrows point where the street goes
  const attrs = { dir: "ltr", role: "group", "aria-label": sprint.name, "data-sprint-panel": sprint.id } as const;
  return skin ? (
    <SkinBanner cut="sm" className={styles.panel} {...attrs}>{body}</SkinBanner>
  ) : (
    <div className={`${styles.panel} ${styles.surface}`} {...attrs}>{body}</div>
  );
};

const NoticeLine: React.FC<{ notice: StreetNotice; compact: boolean }> = ({ notice, compact }) => {
  const tx = useTranslations("hud.streetEvents");
  const unit = useUnits().speed;
  switch (notice.kind) {
    case "started": {
      const length = wayText(notice.sprint.lengthM, unit);
      return (
        <RaceNotice
          tone="accent"
          compact={compact}
          icon="flyingLap"
          text={notice.sprint.name}
          detail={notice.best ? tx("startedBest", { length, time: formatLapTime(notice.best.timeS * 1000) }) : tx("startedFirst", { length })}
        />
      );
    }
    case "trap": {
      const speed = (kmh: number) => `${speedIn(kmh, unit).toFixed(1)} ${SPEED_LABEL[unit]}`;
      return (
        <RaceNotice
          tone={notice.newBest ? "best" : "info"}
          compact={compact}
          icon="flyingLap"
          text={speed(notice.kmh)}
          detail={notice.autopilot ? tx("autopilot") : notice.newBest || notice.bestKmh === null ? notice.name : tx("nameBest", { name: notice.name, value: speed(notice.bestKmh) })}
          // (the slim line has no detail: the best goes beside the speed)
          readout={notice.newBest ? tx("newBest") : compact && notice.bestKmh !== null ? tx("best", { value: speed(notice.bestKmh) }) : undefined}
        />
      );
    }
    case "finished": {
      const deltaS = notice.bestS === null ? null : notice.timeS - notice.bestS;
      const delta = deltaS === null ? "" : formatDeltaFit(deltaS);
      return (
        <RaceNotice
          tone={notice.newBest ? "best" : "info"}
          compact={compact}
          icon="chequered"
          text={formatLapTime(notice.timeS * 1000)}
          detail={notice.autopilot ? tx("autopilot") : notice.newBest || notice.bestS === null ? notice.name : tx("nameBest", { name: notice.name, value: formatLapTime(notice.bestS * 1000) })}
          readout={notice.newBest ? (delta ? tx("newBestBy", { delta }) : tx("newBest")) : delta || undefined}
        />
      );
    }
    case "ended":
      return <RaceNotice tone="info" compact={compact} icon="close" text={tx(`ended.${notice.why}`)} />;
  }
};

/**
 * A free-roam map's speed traps and sprints at the top centre, in every layout: the running sprint's panel, and for a
 * moment what was just driven. The lap box's place is free there, but each layout has it somewhere else; this column
 * already clears every layout's own panels.
 */
export const StreetEventsHud: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { sprint, notice } = useSyncExternalStore(streetHud.subscribe, streetHud.getState, streetHud.getState);
  return (
    <>
      {sprint ? <SprintPanel key={sprint.key} state={sprint} /> : null}
      {notice ? <NoticeLine key={`notice-${notice.key}`} notice={notice} compact={compact} /> : null}
    </>
  );
};
