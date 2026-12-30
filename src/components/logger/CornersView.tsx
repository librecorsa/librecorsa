"use client";

/** Where the time is won or lost: the sector times, what made the most difference, and every corner side by side */
import React from "react";
import { useTranslations } from "use-intl/react";
import { cornerLabel, formatDelta, formatSectorTime } from "@/components/hud/hud-format";
import { cx } from "@/components/ui/styles";
import { useUnits } from "@/lib/settings/ui-prefs";
import { SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { insightsOf, type CornerRow, type Insight, type LapComparison, type Segment } from "@/lib/sim/lap-compare";
import { LapGlyph } from "./LapCard";
import { formatLength } from "./ValuesTable";

/** A stretch's name: its corner's number and name, or the start straight */
export function useSegmentName(): (segment: Segment) => string {
  const tx = useTranslations("hud.dataLogger");
  return (segment) => {
    if (!segment.turn) return tx("startStraight");
    return cornerLabel(segment.turn.number, segment.turn.name)?.full ?? String(segment.turn.number);
  };
}

/** Colour and weight of a time difference of lap A: ahead is A's colour, behind B's; the sign says it too */
const deltaTone = (s: number) => (Math.abs(s) < 0.0005 ? "text-lc-fog" : s < 0 ? "text-lc-azure" : "text-lc-amber");

export const CornersView: React.FC<{ cmp: LapComparison; onPick: (segment: Segment) => void }> = ({ cmp, onPick }) => {
  const tx = useTranslations("hud.dataLogger");
  const units = useUnits();
  const nameOf = useSegmentName();
  const speed = (kmh: number) => String(Math.round(speedIn(kmh, units.speed)));
  const both = !!cmp.a && !!cmp.b;
  const insights = both ? insightsOf(cmp.corners, 3) : [];
  const widest = Math.max(0.05, ...cmp.corners.map((r) => Math.abs(r.gapChange ?? 0)));

  const sentences = (i: Insight): string[] => {
    const where = nameOf(i.segment);
    const out = [i.gapChange > 0 ? tx("insight.loses", { where, gap: i.gapChange.toFixed(3) }) : tx("insight.gains", { where, gap: (-i.gapChange).toFixed(3) })];
    if (i.brakeM !== null) out.push(tx(i.brakeM > 0 ? "insight.brakesLater" : "insight.brakesEarlier", { distance: formatLength(Math.abs(i.brakeM), units.speed) }));
    if (i.apexKmh !== null)
      out.push(tx(i.apexKmh > 0 ? "insight.faster" : "insight.slower", { speed: `${speed(Math.abs(i.apexKmh))} ${SPEED_LABEL[units.speed]}` }));
    if (i.throttleM !== null) out.push(tx(i.throttleM > 0 ? "insight.throttleLater" : "insight.throttleEarlier", { distance: formatLength(Math.abs(i.throttleM), units.speed) }));
    return out;
  };

  /** A value of both laps, A above B */
  const pair = (row: CornerRow, of: (lap: NonNullable<CornerRow["a"]>) => string) => (
    <span className="lc-mono inline-flex flex-col items-end gap-0.5 whitespace-nowrap" dir="ltr">
      {(["a", "b"] as const).map((side) =>
        row[side] ? (
          <span key={side} className="inline-flex items-center gap-1">
            <LapGlyph side={side} className="size-2!" />
            {of(row[side]!)}
          </span>
        ) : null,
      )}
    </span>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <section aria-label={tx("sectors")} className="overflow-x-auto">
        <table className="w-full max-w-[34rem] border-collapse text-lc-caption">
          <thead>
            <tr className="border-b border-lc-line text-lc-slate">
              <th scope="col" className="py-1 text-start font-semibold">
                {tx("sectors")}
              </th>
              {cmp.a ? (
                <th scope="col" className="py-1 text-end font-semibold">
                  {tx("lapA")}
                </th>
              ) : null}
              {cmp.b ? (
                <th scope="col" className="py-1 text-end font-semibold">
                  {tx("lapB")}
                </th>
              ) : null}
              {both ? (
                <th scope="col" className="py-1 text-end font-semibold">
                  {tx("difference")}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {cmp.sectors.map((sec) => {
              const d = sec.aMs > 0 && sec.bMs > 0 ? (sec.aMs - sec.bMs) / 1000 : null;
              return (
                <tr key={sec.sector} className="border-b border-lc-line/50">
                  <th scope="row" className="py-1 text-start font-normal text-lc-fog">
                    {tx("sectorName", { sector: sec.sector })}
                  </th>
                  {cmp.a ? <td className="lc-mono py-1 ps-3 text-end text-lc-chalk">{formatSectorTime(sec.aMs)}</td> : null}
                  {cmp.b ? <td className="lc-mono py-1 ps-3 text-end text-lc-chalk">{formatSectorTime(sec.bMs)}</td> : null}
                  {both ? (
                    <td className={cx("lc-mono py-1 ps-3 text-end font-bold", d === null ? "text-lc-slate" : deltaTone(d))}>
                      <bdi dir="ltr">{d === null ? "–" : formatDelta(d)}</bdi>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {both ? (
        <section aria-label={tx("observations")} className="flex flex-col gap-1.5">
          <h3 className="lc-label m-0 text-lc-slate">{tx("observations")}</h3>
          {insights.length === 0 ? (
            <p className="m-0 text-lc-ui-sm text-lc-fog">{tx("noObservations")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {insights.map((i) => (
                <li key={i.segment.turn?.number ?? 0}>
                  <button
                    type="button"
                    onClick={() => onPick(i.segment)}
                    className="w-full cursor-pointer rounded-lc-nub border border-lc-line bg-lc-titanium/50 px-2.5 py-2 text-start text-lc-ui-sm text-lc-chalk outline-none hover:border-lc-keyline focus:bg-lc-volt focus:text-lc-void"
                  >
                    {sentences(i).join(" ")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <section aria-label={tx("cornerByCorner")} className="overflow-x-auto">
        <table className="w-full min-w-[22rem] border-collapse text-lc-caption">
          <thead>
            <tr className="border-b border-lc-line text-lc-slate">
              <th scope="col" className="py-1 text-start font-semibold">
                {tx("cornerColumn")}
              </th>
              {both ? (
                <th scope="col" className="py-1 text-end font-semibold">
                  {tx("difference")}
                </th>
              ) : null}
              <th scope="col" className="py-1 text-end font-semibold">
                {tx("slowest")}
                <span className="block font-normal">{SPEED_LABEL[units.speed]}</span>
              </th>
              <th scope="col" className="py-1 text-end font-semibold">
                {tx("brakingPoint")}
              </th>
              <th scope="col" className="py-1 text-end font-semibold">
                {tx("fullThrottle")}
              </th>
            </tr>
          </thead>
          <tbody>
            {cmp.corners.map((row, k) => (
              <tr key={k} className="border-b border-lc-line/50 align-middle">
                <th scope="row" className="max-w-[14rem] py-1 text-start font-normal phone:max-w-[7rem]">
                  <button
                    type="button"
                    onClick={() => onPick(row.segment)}
                    className="min-h-7 w-full cursor-pointer truncate rounded-lc-nub px-1.5 py-1 text-start text-lc-chalk outline-none hover:bg-white/5 focus:bg-lc-volt focus:text-lc-void pointer-coarse:min-h-11"
                  >
                    {nameOf(row.segment)}
                  </button>
                </th>
                {both ? (
                  <td className="py-1 text-end">
                    <span className={cx("lc-mono block font-bold", deltaTone(row.gapChange ?? 0))}>
                      <bdi dir="ltr">{formatDelta(row.gapChange ?? 0)}</bdi>
                    </span>
                    {/* Lost to the right of the middle, gained to the left */}
                    <span aria-hidden className="relative ms-auto block h-1 w-20 bg-lc-line" dir="ltr">
                      <span
                        className={cx("absolute inset-y-0", (row.gapChange ?? 0) > 0 ? "left-1/2 bg-lc-amber" : "right-1/2 bg-lc-azure")}
                        style={{ width: `${(Math.min(1, Math.abs(row.gapChange ?? 0) / widest) * 50).toFixed(1)}%` }}
                      />
                    </span>
                  </td>
                ) : null}
                <td className="py-1 text-end">{row.a || row.b ? pair(row, (l) => speed(l.minKmh)) : "–"}</td>
                <td className="py-1 text-end">{row.a || row.b ? pair(row, (l) => (l.brakeAtM === null ? "–" : formatLength(l.brakeAtM, units.speed))) : "–"}</td>
                <td className="py-1 text-end">{row.a || row.b ? pair(row, (l) => (l.throttleAtM === null ? "–" : formatLength(l.throttleAtM, units.speed))) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
};
