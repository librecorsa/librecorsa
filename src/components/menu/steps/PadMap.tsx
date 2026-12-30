"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import {
  PAD_ACTIONS,
  PAD_BRAKE_BUTTON,
  PAD_PEDAL_LABELS,
  PAD_PEDALS,
  PAD_THROTTLE_BUTTON,
  pedalOnButton,
  pedalStick,
  type PadAction,
  type PadButtonBindings,
  type PadPedalSources,
  type PadSteerStick,
} from "@/lib/input/bindings";
import { PadGlyph, type PadButtonName } from "@/components/ui/prompts";
import { cx } from "@/components/ui/styles";
import { PadArt, type PadLook } from "../art/PadArt";
import type { PadFamily } from "../input-mode";
import type { PadState } from "../useMenuNav";

/** Standard-mapping buttons 0..11 as the glyphs name them (the setup's one copy: the controller card reads it too) */
export const PAD_GLYPHS: readonly PadButtonName[] = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "view", "menu", "l3", "r3"];
const GLYPH = PAD_GLYPHS;

type Row = {
  key: string;
  buttons: number[];
  glyph: PadButtonName;
  action: (b: PadButtonBindings) => string | null;
  /** A stick axis the row is about: lit while it moves */
  axis?: number;
  /** A whole stick the row is about, as its x axis: lit while it is pushed */
  stick?: number;
};

/** What a button does: a fixed control, or the action bound to it */
const bound = (button: number) => (b: PadButtonBindings) => PAD_ACTIONS.find((a) => b[a.id] === button)?.label ?? null;
/** What a D-pad axis pair does: its shorthand label when on the default MFD dial pair, else whatever is bound there */
const dpadPair =
  (a: number, b: number, aAction: PadAction, bAction: PadAction, pairLabel: () => string) =>
  (bindings: PadButtonBindings): string | null => {
    if (bindings[aAction] === a && bindings[bAction] === b) return pairLabel();
    const labels = [bound(a)(bindings), bound(b)(bindings)].filter((s): s is string => s !== null);
    return labels.length ? labels.join(" / ") : null;
  };
const btn = (button: number, fixed?: string): Row => ({
  key: `b${button}`,
  buttons: [button],
  glyph: GLYPH[button],
  action: fixed ? () => fixed : bound(button),
});

/**
 * Each side's rows, top to bottom: a button that is a pedal says so, a stick axis with pedals on it gets its own row,
 * and the stick that steers says so on its side
 */
const rows = (sources: PadPedalSources, steer: PadSteerStick | null | undefined): { left: Row[]; right: Row[] } => {
  const button = (b: number) => {
    const pedal = pedalOnButton(sources, b);
    return pedal ? btn(b, PAD_PEDAL_LABELS[pedal]) : btn(b);
  };
  // "Throttle up, brake down": the pedals on one axis (one per half, so two at most), the up / left half first
  const axisRow = (axis: number): Row[] => {
    const on = PAD_PEDALS.flatMap((p) => {
      const s = sources[p];
      return s?.kind === "axis" && s.axis === axis ? [{ p, sign: s.sign }] : [];
    }).sort((a, b) => a.sign - b.sign);
    if (!on.length) return [];
    const vertical = axis % 2 === 1;
    const direction = (sign: number) => (vertical ? (sign < 0 ? "up" : "down") : sign < 0 ? "left" : "right");
    const [first, second] = on;
    const text = () =>
      second
        ? t("setup.padMap.axisPedals", {
            first: first.p,
            firstDirection: direction(first.sign),
            second: second.p,
            secondDirection: direction(second.sign),
          })
        : t("setup.padMap.axisPedal", { pedal: first.p, direction: direction(first.sign) });
    const glyph: PadButtonName = `${axis < 2 ? "ls" : "rs"}-${vertical ? "vertical" : "horizontal"}`;
    return [{ key: `axis${axis}`, buttons: [], glyph, action: text, axis }];
  };
  // A pedal that has a whole stick
  const stickRow = (side: PadSteerStick): Row[] => {
    const pedal = PAD_PEDALS.find((p) => sources[p]?.kind === "stick" && pedalStick(sources[p]) === side);
    if (!pedal) return [];
    const x = side === "left" ? 0 : 2;
    return [{ key: `stick${x}`, buttons: [], glyph: side === "left" ? "ls" : "rs", action: () => t("setup.padMap.anyDirectionPedal", { pedal }), stick: x }];
  };
  return {
    left: [
      button(PAD_BRAKE_BUTTON),
      button(4),
      button(8),
      ...(steer === "right" || steer === null ? [] : [{ key: "steer", buttons: [], glyph: "ls" as const, action: () => t("setup.padMap.steer") }]),
      ...axisRow(0),
      ...axisRow(1),
      ...stickRow("left"),
      button(10),
      { key: "dpad-x", buttons: [14, 15], glyph: "dpad-horizontal", action: dpadPair(14, 15, "mfdPrev", "mfdNext", () => t("setup.padMap.mfdValue")) },
      { key: "dpad-y", buttons: [12, 13], glyph: "dpad-vertical", action: dpadPair(12, 13, "mfdUp", "mfdDown", () => t("setup.padMap.mfdDial")) },
    ],
    right: [
      button(PAD_THROTTLE_BUTTON),
      button(5),
      button(9),
      button(3),
      button(1),
      button(2),
      button(0),
      ...(steer === "right" ? [{ key: "steer", buttons: [], glyph: "rs" as const, action: () => t("setup.padMap.steer") }] : []),
      ...axisRow(2),
      ...axisRow(3),
      ...stickRow("right"),
      button(11),
    ],
  };
};

/** A button's glyph in the lists; ringed in volt while it is held down */
const Chip: React.FC<{ row: Row; family: PadFamily; lit: boolean }> = ({ row, family, lit }) => (
  <span className={cx("inline-flex min-w-9 shrink-0 justify-center rounded-full p-0.5", lit ? "inset-ring-2 inset-ring-lc-volt" : undefined)}>
    <PadGlyph button={row.glyph} family={family} />
  </span>
);

/**
 * Controller map: the connected pad drawn as an Xbox controller or a DualSense, with what every
 * button does either side. Buttons light up as they are pressed; pointing at a row picks its
 * button out on the drawing.
 */
export const PadMap: React.FC<{
  family: PadFamily;
  bindings: PadButtonBindings;
  pedalSources: PadPedalSources;
  /** The stick that steers; null when phone tilt steers; absent: the left */
  steerStick?: PadSteerStick | null;
  pad?: PadState | null;
}> = ({ family, bindings, pedalSources, steerStick, pad }) => {
  const tx = useTranslations("setup.padMap");
  const [picked, setPicked] = useState<string | null>(null);
  const { left, right } = rows(pedalSources, steerStick);
  const pressed = (b: number) => Boolean(pad?.buttons[b]?.pressed);
  const pickedButtons = new Set([...left, ...right].find((r) => r.key === picked)?.buttons ?? []);
  const look = (b: number): PadLook => (pressed(b) ? "pressed" : pickedButtons.has(b) ? "picked" : "rest");
  const steerX = steerStick === "right" ? 2 : 0;
  const steerMoved = steerStick !== null && Math.hypot(pad?.axes[steerX] ?? 0, pad?.axes[steerX + 1] ?? 0) > 0.2;

  const list = (rows: Row[], className: string) => (
    <ul className={`flex flex-col gap-1 ${className}`}>
      {rows.map((r) => {
        const action = r.action(bindings);
        const lit =
          r.key === "steer"
            ? steerMoved
            : r.stick !== undefined
              ? Math.hypot(pad?.axes[r.stick] ?? 0, pad?.axes[r.stick + 1] ?? 0) > 0.2
              : r.axis !== undefined
                ? Math.abs(pad?.axes[r.axis] ?? 0) > 0.2
                : r.buttons.some(pressed);
        return (
          <li
            key={r.key}
            onPointerEnter={() => setPicked(r.key)}
            onPointerLeave={() => setPicked((p) => (p === r.key ? null : p))}
            className={`flex min-h-[38px] items-center gap-2.5 rounded-lc-nub px-1.5 ${
              lit ? "bg-lc-volt/8" : picked === r.key ? "bg-white/5" : ""
            }`}
          >
            <Chip row={r} family={family} lit={lit} />
            <span className={`min-w-0 text-lc-ui-sm leading-tight font-semibold ${action ? "text-lc-chalk" : "text-lc-slate"}`}>
              {action ?? tx("notUsed")}
            </span>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="grid items-center gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-[1fr_minmax(200px,300px)_1fr]">
      <div className="mx-auto w-full max-w-[320px] sm:col-span-2 lg:order-2 lg:col-span-1">
        <PadArt family={family} look={look} axes={pad?.axes ?? []} />
      </div>
      {list(left, "lg:order-1")}
      {list(right, "lg:order-3")}
    </div>
  );
};
