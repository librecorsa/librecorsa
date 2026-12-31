"use client";

/*
 * The pit stop and the car's dials for a touch player, who has no MFD: a small sheet opened from the Phone HUD's tyre
 * panel. Pit: box this lap, the next tyres, repair. Car: brake bias, TC and ABS. The steps and the rules are the MFD's
 * own (mfd-tabs.ts), and so are the words. It goes where no control, instrument or panel is (touch-mfd.ts) and shuts on
 * a tap elsewhere, a second tap on the tyre panel, or by itself, and at the start lights. Shut, it does nothing.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/ui/icons/Icon";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { COMPOUNDS } from "@/components/ui/badges/compounds";
import { carDials, dialStep, pitStep, type CarDialId, type PitRow } from "@/lib/input/mfd-tabs";
import { PIT_COMPOUNDS } from "@/lib/input/mfd-input";
import { repairS } from "@/lib/sim/pit/pit-stop";
import { openTouchMfd, TOUCH_MFD_CLOSE_MS, type NoticePlace } from "@/lib/input/touch-mfd";
import type { Box } from "@/lib/input/touch-layout";
import type { CarTelemetry, LiveTunerPatch, PitStrategyState } from "@/types/f1";
import { useGatedTelemetry } from "./hot-hud";
import type { HotTelemetrySource } from "./hot-hud-writer";
import { usePress } from "./press";
import { useMfdText } from "./mfd/text";
import { dialText } from "./mfd/CarTab";
import styles from "./TouchMfd.module.css";

export type TouchMfdTab = "pit" | "car";

/** The dials the sheet has, of the ones `carDials` gives for the car and the rules */
const SHEET_DIALS: readonly CarDialId[] = ["bias", "tc", "abs"];
/** Damage under this is not repaired (pit-stop.ts `repairS`) */
const DAMAGE_MIN = 0.03;

/** Race control's line as the Phone HUD's layout gives it: centred, this wide and tall, this far down */
interface NoticeLine {
  width: number;
  top: number;
  height: number;
}

/** Places the sheet among the boxes on screen, the touch controls and the HUD's panels, in the HUD frame's own pixels */
function measure(root: HTMLElement, line: NoticeLine): { box: Box; notices: NoticePlace } | null {
  const origin = root.getBoundingClientRect();
  const boxOf = (el: Element): Box | null => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 ? { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height } : null;
  };
  const panel = root.querySelector("[data-tyre-tap]")?.parentElement;
  const tyres = panel ? boxOf(panel) : null;
  if (!tyres) return null;
  const avoid: Box[] = [];
  for (const el of [...document.querySelectorAll("[data-touch-controls] > *"), ...root.querySelectorAll("[style*='--lc-hud-part']")]) {
    const box = el === panel ? null : boxOf(el);
    if (box) avoid.push(box);
  }
  return openTouchMfd({ w: origin.width, h: origin.height }, tyres, avoid, { x: (origin.width - line.width) / 2, y: line.top, w: line.width, h: line.height });
}

/** Whether the sheet is open and where, and which tab it was left on. `offered`: this player, now, can have it */
export function useTouchMfd(rootRef: React.RefObject<HTMLElement | null>, offered: boolean, line: NoticeLine | null) {
  const [at, setAt] = useState<{ box: Box; notices: NoticePlace } | null>(null);
  const [tab, setTab] = useState<TouchMfdTab>("pit");
  /** Counts the presses: each starts the closing time again */
  const [touched, setTouched] = useState(0);
  const open = offered && at !== null;
  const keep = useCallback(() => setTouched((n) => n + 1), []);
  const toggle = useCallback(() => {
    keep();
    setAt(!offered || open || !rootRef.current || !line ? null : measure(rootRef.current, line));
  }, [keep, offered, open, rootRef, line]);

  useEffect(() => {
    if (!offered) setAt(null);
  }, [offered]);
  useEffect(() => {
    if (!open) return;
    const shut = () => setAt(null);
    // A tap on the road or a panel shuts it. A press on a driving control is driving, and is left alone
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-touch-mfd], [data-tyre-tap], [data-touch-controls]")) return;
      shut();
    };
    document.addEventListener("pointerdown", outside, { capture: true, passive: true });
    // A turned or resized screen moves everything it was placed around
    window.addEventListener("resize", shut);
    return () => {
      document.removeEventListener("pointerdown", outside, { capture: true });
      window.removeEventListener("resize", shut);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => setAt(null), TOUCH_MFD_CLOSE_MS);
    return () => window.clearTimeout(id);
  }, [open, touched]);

  return { box: open ? at.box : null, notices: open ? at.notices : null, tab, setTab, touched, keep, toggle };
}

export type TouchMfdState = ReturnType<typeof useTouchMfd>;

/** The sheet draws again only when something it shows moved */
const sheetKeys = (t: CarTelemetry): readonly unknown[] => {
  const s = t.pit?.strategy;
  const tuner = t.liveTuner;
  return [
    s?.nextCompound,
    s?.boxRequested,
    s?.repairDamage,
    Math.round((t.pit?.damage ?? 0) * 100),
    t.pit?.compounds?.join(),
    tuner?.brakeBiasPct,
    tuner?.tcLevel,
    tuner?.absLevel,
    tuner?.absAllowed,
  ];
};

const Tap: React.FC<{
  keep: () => void;
  onTap?: () => void;
  label?: string;
  pressed?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ keep, onTap, label, pressed, className = "", children }) => {
  const press = usePress(() => {
    keep();
    onTap?.();
  });
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={onTap ? undefined : true}
      className={`${styles.tap} ${className}`}
      {...press}
      onPointerUp={keep}
    >
      {children}
    </button>
  );
};

export const TouchMfdSheet: React.FC<{
  mfd: TouchMfdState;
  t: CarTelemetry;
  source?: HotTelemetrySource | null;
  onPit?: (patch: Partial<PitStrategyState>) => void;
  onTune?: (patch: LiveTunerPatch) => void;
}> = ({ mfd, t: held, source, onPit, onTune }) => {
  const t = useGatedTelemetry(source, held, sheetKeys);
  const text = useMfdText();
  const { box, keep } = mfd;
  const pit = onPit ? t.pit : undefined;
  const tuner = onTune ? t.liveTuner : undefined;
  const dials = tuner ? carDials(tuner).filter((d) => SHEET_DIALS.includes(d.id)) : [];
  const tabs: TouchMfdTab[] = [...(pit ? (["pit"] as const) : []), ...(dials.length ? (["car"] as const) : [])];
  const tab = tabs.includes(mfd.tab) ? mfd.tab : tabs[0];
  if (!box || !tab) return null;

  const rows: React.ReactNode[] = [];
  if (tab === "pit" && pit) {
    const s = pit.strategy;
    const compounds = pit.compounds ?? PIT_COMPOUNDS;
    // The MFD's own steps, with no plans: the sheet has none to change
    const step = (row: PitRow, dir: -1 | 1) => {
      const { patch } = pitStep(row, dir, s, [], compounds);
      return patch ? () => onPit!(patch) : undefined;
    };
    const repair = pit.damage >= DAMAGE_MIN ? repairS(pit.damage, 0) : 0;
    rows.push(
      <Tap key="box" keep={keep} pressed={s.boxRequested} className={s.boxRequested ? styles.called : ""} onTap={step("box", s.boxRequested ? -1 : 1)}>
        <span dir="auto">{s.boxRequested ? text.pit.boxing : text.pit.box}</span>
      </Tap>,
      <div key="tyres" className={styles.stepper} role="group" aria-label={`${text.pit.tyres}: ${COMPOUNDS[s.nextCompound].name}`}>
        <Tap keep={keep} label={`${text.pit.tyres} −`} onTap={step("tyres", -1)}>
          <Icon name="previous" size="xs" />
        </Tap>
        <span className={styles.value}>
          <CompoundGlyph compound={s.nextCompound} size={24} />
        </span>
        <Tap keep={keep} label={`${text.pit.tyres} +`} onTap={step("tyres", 1)}>
          <Icon name="next" size="xs" />
        </Tap>
      </div>,
      <Tap key="repair" keep={keep} pressed={s.repairDamage} className={s.repairDamage ? styles.on : ""} onTap={step("repair", s.repairDamage ? -1 : 1)}>
        <span dir="auto">{text.pit.repair}</span>
        <span className="lc-data" dir="auto">
          {s.repairDamage ? `${text.pit.on}${repair ? ` +${repair.toFixed(1)} s` : ""}` : text.pit.off}
        </span>
      </Tap>,
    );
  } else if (tuner) {
    for (const { id } of dials) {
      const step = (dir: -1 | 1) => {
        const patch = dialStep(tuner, id, dir);
        return patch ? () => onTune!(patch) : undefined;
      };
      rows.push(
        <div key={id} className={styles.stepper} role="group" aria-label={text.dials[id].title}>
          <Tap keep={keep} label={`${text.dials[id].title} −`} onTap={step(-1)}>
            <Icon name="remove" size="xs" />
          </Tap>
          <span className={styles.value}>
            <small>{text.dials[id].short}</small>
            <b className="lc-data" data-dial={id}>
              {dialText(id, tuner, text, null)}
            </b>
          </span>
          <Tap keep={keep} label={`${text.dials[id].title} +`} onTap={step(1)}>
            <Icon name="add" size="xs" />
          </Tap>
        </div>,
      );
    }
  }

  return (
    <div
      data-touch-mfd=""
      data-touch-ignore=""
      role="dialog"
      aria-label={text.tabsLabel}
      className={styles.sheet}
      style={{ left: box.x, top: box.y, width: box.w }}
      // Between the buttons too: nothing on the sheet reaches what is beneath it
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        keep();
      }}
      onPointerUp={keep}
    >
      <div className={styles.tabs}>
        {tabs.map((id) => (
          <Tap key={id} keep={keep} pressed={id === tab} className={id === tab ? styles.tab : ""} onTap={() => mfd.setTab(id)}>
            <span dir="auto">{text.tabs[id]}</span>
          </Tap>
        ))}
      </div>
      {rows}
      <i key={mfd.touched} aria-hidden className={styles.drain} style={{ animationDuration: `${TOUCH_MFD_CLOSE_MS}ms` }} />
    </div>
  );
};
