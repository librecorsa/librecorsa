"use client";

import { getActivePointToPoint } from "@/lib/track-data";
import React, { useMemo, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, PlayerDamageStatus, TireCompound } from "@/types/f1";
import { PHONE_MAP_WIDTH, phoneHudLayout } from "@/lib/settings/phone-hud";
import { useTouchFrame } from "../touch-frame";
import { usePress } from "../press";
import styles from "./PhoneHud.module.css";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { Icon } from "@/components/ui/icons/Icon";
import { Trend } from "@/components/ui/icons/Trend";
import { formatDelta } from "@/components/ui/badges/DeltaBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import {
  atShiftPoint,
  deltaDigits,
  formatLapClock,
  formatSpeed,
  formatTemp,
  HUD_GREEN,
  HUD_LOSS,
  HUD_RED,
  HUD_SHIFT,
  speedUnit,
  tyreHeatColor,
} from "../hud-format";
import { anchor, formatOnce, gearLabel, hudPartDrawn, hudPartMoved, type HudDesignProps } from "./hud-style-parts";
import { PhoneMap } from "./PhoneMap";
import { HotEl, HotHudProvider, HotSlot, useHotLayer } from "../hot-hud";
import type { HotCtx, HotField } from "../hot-hud-writer";
import { useDisplayLap } from "./third-party-parts";
import { aeroReadout } from "../aero-label";

import { raceClockText } from "@/components/hud/race-clock";
import { PHONE_SCREEN_QUERY } from "@/lib/settings/hud-layouts";
import { onFreeRoamMap, untimedLapWord } from "@/lib/free-roam";
/** A phone in either orientation: narrow, or a landscape screen this short */
const PHONE_QUERY = PHONE_SCREEN_QUERY;

function subscribePhone(onChange: () => void) {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** True on a phone-sized screen, where the Phone HUD replaces the chosen style */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

/** The in-game HUD and the driving fixtures use the same safe area for the instruments and the notices. */
export function usePhoneHudLayout(ref: React.RefObject<HTMLElement | null>, active: boolean, scale: number, touch: boolean, menu = false) {
  const { width, height, safe } = useTouchFrame(ref, active);
  return active ? phoneHudLayout(width - safe.left - safe.right, height, scale, touch, height - safe.top - safe.bottom, menu) : undefined;
}

/** The Phone HUD's words in the current language, resolved once per language */
function usePhoneWords() {
  const tx = useTranslations("hudStyles.phone");
  const tb = useTranslations("hudStyles.blade");
  const tf = useTranslations("hudStyles.f1Like");
  const parts = useTranslations("hudStyles.parts");
  const tm = useTranslations("hud.mfd");
  return useMemo(
    () => ({
      openSheet: tm("open"),
      closeSheet: tm("close"),
      timing: tx("timing"),
      outLap: untimedLapWord(tx("outLap")),
      /** "Lap 3" on a circuit, "Run 3" on a hill climb */
      lapOrRun: formatOnce((kind: "lap" | "run", lap: number) => tx("lapOrRun", { kind, lap: String(lap) })),
      raceLap: formatOnce((lap: number, total: number) =>
        total ? tx("raceLapOfTotal", { lap: String(lap), total: String(total) }) : tx("raceLap", { lap: String(lap) }),
      ),
      /** The race's length, on the grid */
      raceLaps: formatOnce((laps: number) => tx("raceLaps", { laps: String(laps) })),
      positionOf: formatOnce((position: number, total: number) => tb("positionOf", { position, total })),
      tyres: tx("tyres"),
      tyre: formatOnce((corner: string, temp: string, tread: number) => tx("tyre", { corner, temp, tread })),
      corners: [tb("corners.fl"), tb("corners.fr"), tb("corners.rl"), tb("corners.rr")],
      punctured: tb("punctured"),
      limitsSpoken: formatOnce((count: number, of: number) => tb("limitsSpoken", { count, of })),
      penalty: formatOnce((seconds: number) => tb("penalty", { seconds })),
      damage: formatOnce((pct: number) => tf("damage", { pct })),
      invalid: parts("invalid"),
    }),
    [tx, tb, tf, parts, tm],
  );
}

type PhoneWords = ReturnType<typeof usePhoneWords>;

/** What race control has on the player: track limits strikes, time penalties and damage */
interface PhoneStatus {
  showLimits: boolean;
  limitCount: number;
  limitOf: number;
  totalPenaltyS: number;
  damage: PlayerDamageStatus | undefined;
  showDamage: boolean;
  hasPuncture: boolean;
  /** Damage bad enough to read in red */
  damageBad: boolean;
}

/** Rev lights: six green, three red, three in the shift colour */
const LEDS = 12;
const ledColor = (i: number) => (i < 6 ? HUD_GREEN : i < 9 ? HUD_RED : HUD_SHIFT);

function phoneStatus(t: CarTelemetry): PhoneStatus {
  const race = t.race;
  const limits = t.trackLimits;
  const playerRow = race?.standings.find((s) => s.isPlayer);
  const damage = race?.damage ?? t.practiceDamage;
  const hasPuncture = Boolean(damage?.punctured.some(Boolean));
  return {
    showLimits: Boolean(limits && limits.strikesPerPenalty > 0 && limits.warnings > 0),
    limitCount: limits ? limits.warnings : 0,
    limitOf: limits?.ladder?.scoring === "weighted_pts" ? limits.ladder.pointsAllowed : limits?.strikesPerPenalty ?? 0,
    totalPenaltyS: Math.max(limits?.penaltyS ?? 0, playerRow?.penaltyS ?? 0),
    damage,
    showDamage: Boolean(damage && (damage.terminal || hasPuncture || damage.overall >= 0.08)),
    hasPuncture,
    damageBad: Boolean(damage && (damage.terminal || hasPuncture || damage.overall >= 0.45)),
  };
}

/** Track limits strikes (icon, count, a pip per strike), time penalties and damage, each only while there is something to say */
const StatusChips: React.FC<{ s: PhoneStatus; w: PhoneWords }> = ({ s, w }) => {
  if (!s.showLimits && s.totalPenaltyS <= 0 && !s.showDamage) return null;
  const pct = Math.round((s.damage?.overall ?? 0) * 100);
  return (
    <div className={`${styles.panel} ${styles.status}`}>
      {s.showLimits ? (
        <span className="inline-flex items-center gap-1" aria-label={w.limitsSpoken(s.limitCount, s.limitOf)}>
          <Icon name="trackLimits" size="xs" className={`size-3 ${s.limitCount > 0 ? "text-lc-caution" : "text-lc-slate"}`} />
          <span className={`lc-data text-[11px] leading-none ${s.limitCount > 0 ? "text-lc-caution" : "text-lc-chalk"}`}>
            {s.limitCount}/{s.limitOf}
          </span>
          {Number.isInteger(s.limitCount) && s.limitOf <= 6 && !s.showDamage && s.totalPenaltyS <= 0 ? (
            <span aria-hidden className="flex gap-0.5">
              {Array.from({ length: s.limitOf }, (_, i) => (
                <i key={i} className={`block size-1.5 rounded-[1px] ${i < s.limitCount ? "bg-lc-caution" : "bg-white/20"}`} />
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
      {s.totalPenaltyS > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-lc-loss">
          <Icon name="penalty" size="xs" className="size-3" />
          <span className="lc-data text-[11px] leading-none">{w.penalty(s.totalPenaltyS)}</span>
        </span>
      ) : null}
      {s.showDamage ? (
        <span className={`inline-flex items-center gap-0.5 ${s.damageBad ? "text-lc-loss" : "text-lc-caution"}`} aria-label={w.damage(pct)}>
          <Icon name={s.hasPuncture ? "puncture" : "damage"} size="xs" className="size-3" />
          <span className="lc-data text-[11px] leading-none">{pct}%</span>
        </span>
      ) : null}
    </div>
  );
};

const phoneDelta = (c: HotCtx) => c.deltaS === null ? "" : formatDelta(Math.max(-999.9, Math.min(999.9, c.deltaS)), deltaDigits(c.deltaS));
const deltaTrend = (c: HotCtx) => {
  const sign = phoneDelta(c)[0];
  return !sign ? null : sign === "±" ? "level" : sign === "+" ? "loss" : "gain";
};

/** Keep the localized spoken value and visible gap on the same sample. */
const PhoneDelta = () => {
  const tx = useTranslations("common.delta");
  return (
    <HotEl as="div" className={styles.delta} fields={[
      { to: "attr:data-trend", read: deltaTrend },
      { to: "style:display", read: (c) => c.deltaS === null ? "none" : null },
      { to: "attr:aria-label", read: (c) => {
        const trend = deltaTrend(c);
        return trend ? tx("spoken", { trend: trend === "level" ? "level" : trend === "gain" ? "faster" : "slower", seconds: phoneDelta(c).slice(1), best: "no" }) : null;
      } },
    ]}>
      <span className="lc-mono inline-flex items-center gap-1 tabular-nums">
        <HotSlot keys={(c) => [deltaTrend(c)]}>
          {(c) => <Trend direction={deltaTrend(c) === "gain" ? "up" : deltaTrend(c) === "loss" ? "down" : "level"} size="0.9em" />}
        </HotSlot>
        <HotEl fields={[{ to: "text", read: phoneDelta }]} />
      </span>
    </HotEl>
  );
};

/** The corners as the telemetry lists them: front left, front right, rear left, rear right */
const CORNERS = [0, 1, 2, 3] as const;

/**
 * The tyres (#288): each temperature in the colour of its heat (a flat one red, with the
 * puncture mark), then the compound and the most worn tyre's tread
 */
/** The tread left on the most worn tyre (%), as the chip under the compound shows it */
const treadOf = (t: CarTelemetry, i: number): number => Math.max(0, Math.min(100, Math.round(100 - (t.tireWearPct[i] ?? 0))));
const leastTread = (t: CarTelemetry): number => Math.min(treadOf(t, 0), treadOf(t, 1), treadOf(t, 2), treadOf(t, 3));
const tyreRange = (t: CarTelemetry): readonly [number, number] => t.tireOptimalTempC ?? ([85, 105] as const);

const PhoneTyres: React.FC<{ t: CarTelemetry; compound: TireCompound; w: PhoneWords; s: PhoneStatus }> = ({ t, compound, w, s }) => {
  const units = useUnits();
  const corner = (i: number): readonly HotField[] => [
    { to: "text", read: (c: HotCtx) => formatTemp(c.t.tireTempsC[i] ?? 0, units) },
    { to: "style:color", read: (c: HotCtx) => tyreHeatColor(c.t.tireTempsC[i] ?? 0, tyreRange(c.t)) },
    { to: "attr:aria-label", read: (c: HotCtx) => w.tyre(w.corners[i], formatTemp(c.t.tireTempsC[i] ?? 0, units), treadOf(c.t, i)) },
  ];
  const tread: readonly HotField[] = [
    { to: "class", read: (c: HotCtx) => `lc-data text-[10px] leading-none ${leastTread(c.t) < 25 ? "text-lc-loss" : leastTread(c.t) < 50 ? "text-lc-caution" : "text-lc-fog"}` },
    { to: "text", read: (c: HotCtx) => `${leastTread(c.t)}%` },
  ];
  return (
    <section role="group" aria-label={w.tyres} className="contents">
      <div className={styles.temps}>
        {CORNERS.map((i) => {
          // The damage lists its corners FR, FL, RR, RL; the temperatures go FL, FR, RL, RR
          const flat = Boolean(s.damage?.punctured?.[i ^ 1]);
          return flat ? (
            <span
              key={i}
              aria-label={`${w.corners[i]}: ${w.punctured}`}
              className={`lc-data ${styles.temp}`}
              style={{ color: HUD_LOSS }}
            >
              <Icon name="puncture" size="xs" className="size-3" />
            </span>
          ) : (
            <HotEl key={i} className={`lc-data ${styles.temp}`} fields={corner(i)} />
          );
        })}
      </div>
      <span className={styles.compound}>
        <CompoundGlyph compound={compound} size={16} />
        <HotEl fields={tread} />
      </span>
    </section>
  );
};

/** In landscape the drive instruments sit above the road. Portrait pairs them with timing on the right,
 * leaving the road and both thumb zones clear. Flags stay in the common notice column in either orientation. */
export const PhoneHud: React.FC<HudDesignProps> = ({
  t, deltaS, revRange, scale = 1, touch = false, lapInvalid, compound = "medium",
  phoneLayout = phoneHudLayout(844, 390, scale, touch), map, phoneMap, tyreTap,
}) => {
  const { k, leftTop, menuStep, leftScale, tyreLeft, tyreTop, inset, dashTop, columns } = phoneLayout;
  // Where there is no room the map is not drawn, unless the player has put it somewhere else in the layout editor
  const mapPlace = phoneMap && !columns && hudPartDrawn("track map")
    ? (phoneLayout.map ?? (hudPartMoved("track map") ? { offset: 78 * k + 6, width: PHONE_MAP_WIDTH.min } : null))
    : null;
  const topOf = (top: number, origin: string) => (hudPartMoved(origin) ? top - menuStep : top);
  // The driving numbers below are written straight into their leaves at the telemetry's rate (hot-hud.tsx); everything
  // else on this layout moves rarely enough to render
  const layer = useHotLayer({ t, deltaS, lapInvalid });
  const race = t.race;
  const [revStart, revFull] = revRange;
  const litOf = (rpm: number) => Math.round(Math.min(1, Math.max(0, (rpm - revStart) / (revFull - revStart))) * LEDS);
  const shiftOf = (rpm: number) => atShiftPoint(rpm, revFull);
  const hasErs = t.f12026?.hasErs ?? true;
  // DRS or X-mode open: the touch Aero button rings it too, but a controller hides the touch controls
  const aero = aeroReadout(t);
  const units = useUnits();
  const w = usePhoneWords();
  const lap = useDisplayLap(t);
  const status = phoneStatus(t);
  const tyrePress = usePress(() => tyreTap?.toggle());
  const gearFields: readonly HotField[] = [
    { to: "attr:data-shift", read: (c) => shiftOf(c.t.rpm) ? "" : null },
    { to: "text", read: (c) => gearLabel(c.t.gear) },
  ];
  const ledFields = (i: number): readonly HotField[] => [
    { to: "style:background-color", read: (c) => (shiftOf(c.t.rpm) ? HUD_SHIFT : i < litOf(c.t.rpm) ? ledColor(i) : "rgb(255 255 255 / .2)") },
  ];
  const clockFields: readonly HotField[] = [
    { to: "attr:data-invalid", read: (c) => c.lapInvalid ? "" : null },
    { to: "text", read: (c) => formatLapClock(c.t) },
  ];
  // On the grid the race's length, as Blade gives it
  const gridLaps = race && race.phase === "lights" && race.totalLaps ? race.totalLaps : 0;
  // A timed race: its time left instead, on the grid too
  const lapText = race
    ? (raceClockText(race) ??
      (gridLaps
        ? w.raceLaps(gridLaps)
        : w.raceLap(lap, race.totalLaps ?? 0)))
    : t.outLap
      ? w.outLap
      : w.lapOrRun(getActivePointToPoint() ? "run" : "lap", lap);

  return (
    <HotHudProvider value={layer}>
      <div className="pointer-events-none absolute inset-0 select-none">
        <div
          className={`${styles.panel} ${styles.position}`}
          style={{ left: inset, top: topOf(leftTop, "top left"), ...anchor(leftScale, "top left") }}
        >
          {race ? (
            <span className={`lc-disp ${styles.place}`} aria-label={w.positionOf(race.position, race.standings.length)}>
              P{race.position}<span>/{race.standings.length}</span>
            </span>
          ) : null}
          <span className={race ? `lc-data ${styles.lap}` : `lc-disp ${styles.solo}`} dir={gridLaps ? "auto" : undefined}>
            {lapText}
          </span>
        </div>

        {hudPartDrawn("center left") ? (
          <div
            className={`${styles.panel} ${styles.tyres}`}
            style={{ left: tyreLeft, top: topOf(tyreTop, "center left"), ...anchor(leftScale, "center left"), transformOrigin: "top left" }}
          >
            <PhoneTyres t={t} compound={compound} w={w} s={status} />
            {tyreTap ? (
              <button
                type="button"
                data-tyre-tap=""
                aria-label={tyreTap.open ? w.closeSheet : w.openSheet}
                aria-expanded={tyreTap.open}
                className={styles.tyreTap}
                // At the smallest HUD size the panel is 29 px tall: the press reaches past it to 44
                style={{ top: Math.min(0, (42 - 44 / leftScale) / 2), bottom: Math.min(0, (42 - 44 / leftScale) / 2) }}
                {...tyrePress}
              >
                <span className={styles.tyreMark} style={{ top: `calc(50% - 11px)` }}>
                  <Icon name={tyreTap.open ? "close" : "options"} size="xs" className="size-2.5" />
                </span>
              </button>
            ) : null}
          </div>
        ) : null}

        <div
          className={`${styles.panel} ${styles.drive}`}
          style={{
            ...anchor(k, "top center"),
            top: dashTop,
            ...(columns ? { right: inset, transformOrigin: "top right" } : { left: "50%", translate: "-50% 0" }),
          }}
        >
          <HotEl className={`lc-disp ${styles.gear}`} fields={gearFields} />
          <div className={styles.readout}>
            <div className={styles.rev} aria-hidden>
              {Array.from({ length: LEDS }, (_, i) => <HotEl key={i} fields={ledFields(i)} />)}
            </div>
            <div className={`lc-data ${styles.speed}`}>
              <HotEl data-hud-speed="" fields={[{ to: "text", read: (c) => formatSpeed(c.t.speedKmh, units) }]} />
              <span className={styles.unit}>
                {aero.open ? <Icon name="drsOpen" size="xs" className="text-lc-info" label={aero.label} /> : null}
                {speedUnit(units)}
              </span>
            </div>
            {hasErs ? (
              <div className={styles.energy} aria-hidden>
                <HotEl fields={[{ to: "class", read: (c) => c.t.mgukPowerKw > 0 ? "text-lc-info" : "text-lc-slate" }]}>
                  <Icon name="ers" size="xs" className="size-3 shrink-0" />
                </HotEl>
                <span className={styles.battery}>
                  <HotEl fields={[{ to: "style:transform", read: (c) => `scaleX(${c.t.ersBatteryPercent / 100})` }]} />
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {mapPlace ? (
          // Not one of the panels the touch controls keep clear of: switching the map on never moves a thumb's button
          <div
            data-phone-map=""
            data-touch-ignore=""
            className={`${styles.panel} ${styles.map}`}
            style={{
              left: `calc(50% + ${mapPlace.offset}px)`,
              top: dashTop,
              width: mapPlace.width,
              ...anchor(k, "top center", "track-map"),
              transformOrigin: "top left",
            }}
          >
            <PhoneMap map={map} t={t} />
          </div>
        ) : null}

        <section aria-label={w.timing} data-phone-timing="" className={styles.timing} style={{ top: 12, right: inset, ...anchor(k, "top right") }}>
          {onFreeRoamMap() ? null : <div className={`${styles.clock} ${styles.panel}`}>
            <HotSlot keys={(c) => [c.lapInvalid]}>
              {(c) => c.lapInvalid ? <Icon name="trackLimits" /> : <Icon name="lapTimes" className="text-lc-fog" />}
            </HotSlot>
            <div className="min-w-0 text-end">
              <HotEl className={`lc-data block ${styles.time}`} data-hud-clock="" fields={clockFields} />
              <HotSlot keys={(c) => [c.lapInvalid]}>
                {(c) => c.lapInvalid
                  ? <span className="block truncate text-lc-caption font-semibold">{w.invalid}</span>
                  : <PhoneDelta />}
              </HotSlot>
            </div>
          </div>}
          <StatusChips s={status} w={w} />
        </section>
      </div>
    </HotHudProvider>
  );
};
