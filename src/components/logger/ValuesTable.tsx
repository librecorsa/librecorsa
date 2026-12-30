"use client";

/** Both laps' values where the cursor stands: written straight into the cells, so following it costs no render */
import React, { useRef } from "react";
import { useTranslations } from "use-intl/react";
import { formatDelta } from "@/components/hud/hud-format";
import { useUnits } from "@/lib/settings/ui-prefs";
import type { SpeedUnit } from "@/lib/settings/player-settings";
import { distanceIn, DISTANCE_LABEL, HEIGHT_LABEL, heightIn, SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { gridIndex, type LapComparison } from "@/lib/sim/lap-compare";
import type { LapGrid } from "@/lib/sim/lap-trace";
import { useCursor, type Cursor } from "./cursor";
import type { Side } from "./draw";
import { LapGlyph } from "./LapCard";

/** A length along the lap: metres, or feet with mph */
export const formatLength = (m: number, unit: SpeedUnit) => `${Math.round(heightIn(m, unit)).toLocaleString()} ${HEIGHT_LABEL[unit]}`;
/** A distance axis label: as `formatLength`, in km or miles from a kilometre up (`digits` decimals) */
export const formatDistance = (m: number, unit: SpeedUnit, digits: number) =>
  m >= 1000 ? `${distanceIn(m / 1000, unit).toFixed(digits)} ${DISTANCE_LABEL[unit]}` : formatLength(m, unit);
/** Lap time so far: m:ss.s */
const clock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, "0")}`;
};
const signed = (v: number, digits: number) => `${v > 0.0001 ? "+" : v < -0.0001 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;

/** "Lap B ahead by 0.214 s", or "Level" */
export function useGapWords(): (gap: number) => string {
  const tx = useTranslations("hud.dataLogger");
  return (gap) => {
    if (Math.abs(gap) < 0.0005) return tx("level");
    return gap > 0 ? tx("aheadB", { gap: gap.toFixed(3) }) : tx("aheadA", { gap: (-gap).toFixed(3) });
  };
}

export const ValuesTable: React.FC<{ cursor: Cursor; cmp: LapComparison }> = ({ cursor, cmp }) => {
  const tx = useTranslations("hud.dataLogger");
  const units = useUnits();
  const gapWords = useGapWords();
  const cells = useRef(new Map<string, HTMLElement>());
  const cell = (key: string) => (el: HTMLElement | null) => {
    if (el) cells.current.set(key, el);
    else cells.current.delete(key);
  };
  const write = (key: string, value: string) => {
    const el = cells.current.get(key);
    if (el && el.textContent !== value) el.textContent = value;
  };

  const rows: { key: string; label: string; of: (g: LapGrid, i: number) => string }[] = [
    { key: "time", label: tx("time"), of: (g, i) => clock(g.t[i]) },
    { key: "speed", label: `${tx("speed")} (${SPEED_LABEL[units.speed]})`, of: (g, i) => String(Math.round(speedIn(g.speedKmh[i], units.speed))) },
    { key: "gear", label: tx("channel.gear"), of: (g, i) => (g.gear[i] < 0 ? "R" : g.gear[i] === 0 ? "N" : String(g.gear[i])) },
    { key: "throttle", label: `${tx("channel.throttle")} (%)`, of: (g, i) => String(Math.round(g.throttle[i] * 100)) },
    { key: "brake", label: `${tx("channel.brake")} (%)`, of: (g, i) => String(Math.round(g.brake[i] * 100)) },
    { key: "steering", label: `${tx("channel.steering")} (%)`, of: (g, i) => signed(Math.round(g.steer[i] * 100), 0) },
    { key: "latG", label: tx("channel.latG"), of: (g, i) => signed(g.latG[i], 2) },
    { key: "longG", label: tx("channel.longG"), of: (g, i) => signed(g.longG[i], 2) },
  ];
  const sides: [Side, LapGrid | null][] = [
    ["a", cmp.a],
    ["b", cmp.b],
  ];

  useCursor(cursor, (s) => {
    const i = gridIndex(cmp.s, s);
    write("distance", formatLength(cmp.s[i], units.speed));
    write("gap", cmp.gap ? `${formatDelta(cmp.gap[i])} s · ${gapWords(cmp.gap[i])}` : "–");
    for (const row of rows) for (const [side, g] of sides) write(`${side}.${row.key}`, g ? row.of(g, i) : "–");
  });

  return (
    <table className="w-full min-w-0 border-collapse text-lc-caption" aria-label={tx("values")}>
      <caption className="sr-only">{tx("values")}</caption>
      <thead>
        <tr className="border-b border-lc-line">
          <th scope="col" className="py-1 text-start font-semibold text-lc-slate">
            <span ref={cell("distance")} className="lc-mono text-lc-chalk" dir="ltr" />
          </th>
          {sides.map(([side]) => (
            <th key={side} scope="col" className="w-16 py-1 text-end font-semibold text-lc-fog">
              <span className="inline-flex items-center gap-1">
                <LapGlyph side={side} />
                <span>{side === "a" ? "A" : "B"}</span>
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-b border-lc-line/50">
            <th scope="row" className="py-1 pe-1 text-start font-normal text-lc-slate">
              {row.label}
            </th>
            {sides.map(([side]) => (
              <td key={side} className="lc-mono py-1 ps-1 text-end text-lc-chalk">
                <bdi ref={cell(`${side}.${row.key}`)} dir="ltr" />
              </td>
            ))}
          </tr>
        ))}
        <tr>
          <th scope="row" className="py-1 text-start align-top font-normal text-lc-slate">
            {tx("gapRow")}
          </th>
          <td colSpan={2} className="lc-mono py-1 text-end text-lc-chalk">
            <bdi ref={cell("gap")} />
          </td>
        </tr>
      </tbody>
    </table>
  );
};
