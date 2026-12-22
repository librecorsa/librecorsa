"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import { HudReading, useHudCue, useHudWriter } from "./hot-hud";
import type { RadarBlip } from "@/types/f1";
import {
  evaluateRadar,
  RADAR_CAR_L as CAR_L,
  RADAR_CAR_W as CAR_W,
  RADAR_VIEW_RANGE_M as VIEW_RANGE_M,
  radarSideArcPath,
  type EvaluatedRadarBlip,
} from "./third-party-data";

const emptyRadar = evaluateRadar([]);
const project = (cars?: RadarBlip[]) => cars?.length ? evaluateRadar(cars) : emptyRadar;

/**
 * Top-down spatial proximity radar that stays transparent in clear air, fades in per-car based on longitudinal
 * distance and a 90° forward sightline exclusion cone, and projects dynamic two-stage (yellow / orange) overlap
 * arcs that track the lateral gap and longitudinal bearing of cars alongside. `rangeM` is how far it sees from its
 * middle to its edge: a closer range draws the cars bigger (the MFD's Radar sheet), its rings and lines staying as thin.
 */
export const ProximityRadar: React.FC<{ blips: RadarBlip[] | undefined; size?: number; forceVisible?: boolean; rangeM?: number }> = ({
  blips,
  size = 168,
  forceVisible = false,
  rangeM: range = VIEW_RANGE_M,
}) => {
  // Line widths are in metres: scaled with the range so a close-up keeps the default's look
  const u = range / VIEW_RANGE_M;
  const writer = useHudWriter();
  // Every SVG field and the shape check share one projection per sample.
  const samples = (cars?: RadarBlip[]) => forceVisible && !cars?.length ? blips : cars;
  let seen = writer?.ctx.t;
  let view = project(seen ? samples(seen.radar) : blips);
  const current = () => {
    const sample = writer?.ctx.t;
    if (sample && seen !== sample) {
      seen = sample;
      view = project(samples(sample.radar));
    }
    return view;
  };
  const { blips: evaluated, leftCar, rightCar } = useHudCue(blips, current, (t) => t.radar,
    (a, b) => a.blips.length === b.blips.length && !!a.leftCar === !!b.leftCar && !!a.rightCar === !!b.rightCar);
  const tx = useTranslations("hud.proximityRadar");
  // The radar draws every frame; its spoken name changes only with the count and the sides
  const count = evaluated.length;
  const side = leftCar && rightCar ? "both" : leftCar ? "left" : rightCar ? "right" : "none";
  const label = useMemo(() => (count ? tx("carsClose", { count, side }) : tx("clear")), [tx, count, side]);

  const renderSideArc = (s: 1 | -1, target: EvaluatedRadarBlip) => {
    // Alongside: caution when overlapping a little, loss when the cars overlap fully (the arc also thickens)
    const car = () => (s === 1 ? current().rightCar : current().leftCar) ?? target;
    return (
      <HudReading as="path" fields={[
        { to: "attr:d", read: () => radarSideArcPath(s, car()) },
        { to: "attr:stroke", read: () => car().overlapLevel === 2 ? "var(--color-lc-loss)" : "var(--color-lc-caution)" },
        { to: "style:stroke-opacity", read: () => Math.max(0.55, car().opacity) },
        { to: "style:stroke-width", read: () => (car().overlapLevel === 2 ? 2.1 : 1.6) * u },
      ]}
        fill="none"
        strokeLinecap="round"
      />
    );
  };

  return (
    <HudReading as="div"
      className="pointer-events-none transition-opacity duration-150 ease-out"
      fields={[{ to: "style:opacity", read: () => Math.max(forceVisible ? 0.9 : 0, current().opacity) }]}
      style={{ width: size, height: size }}
      aria-hidden={evaluated.length === 0}
      role="img"
      aria-label={label}
    >
      <svg viewBox={`${-range} ${-range} ${range * 2} ${range * 2}`} className="h-full w-full">
        <defs>
          <radialGradient id="lc-radar-bg">
            <stop offset="0%" stopColor="var(--color-lc-void)" stopOpacity={0.58} />
            <stop offset="100%" stopColor="var(--color-lc-void)" stopOpacity={0} />
          </radialGradient>
        </defs>
        <circle r={range} fill="url(#lc-radar-bg)" />
        <circle r={range * 0.32} fill="none" stroke="var(--color-lc-chalk)" strokeOpacity={0.14} strokeWidth={0.25 * u} />
        <circle r={range * 0.64} fill="none" stroke="var(--color-lc-chalk)" strokeOpacity={0.08} strokeWidth={0.25 * u} />
        <line x1={0} y1={-range} x2={0} y2={range} stroke="var(--color-lc-chalk)" strokeOpacity={0.06} strokeWidth={0.25 * u} />
        <line x1={-range} y1={0} x2={range} y2={0} stroke="var(--color-lc-chalk)" strokeOpacity={0.06} strokeWidth={0.25 * u} />
        {leftCar ? renderSideArc(-1, leftCar) : null}
        {rightCar ? renderSideArc(1, rightCar) : null}
        {evaluated.map((initial, i) => {
          const car = () => current().blips[i] ?? initial;
          return (
            <HudReading as="rect" key={i}
              x={-CAR_W / 2} y={-CAR_L / 2} width={CAR_W} height={CAR_L} rx={0.6}
              stroke="var(--color-lc-void)" strokeWidth={0.35 * u}
              fields={[
                { to: "attr:fill", read: () => {
                  const { overlapLevel, blip } = car();
                  return overlapLevel === 2 ? "var(--color-lc-loss)" : overlapLevel === 1 ? "var(--color-lc-caution)" : blip.color;
                } },
                { to: "style:fill-opacity", read: () => Math.max(0.25, car().opacity) },
                { to: "style:stroke-opacity", read: () => Math.max(0.35, car().opacity) },
                { to: "attr:transform", read: () => {
                  const b = car().blip;
                  return `translate(${b.x.toFixed(2)} ${(-b.z).toFixed(2)}) rotate(${((b.yaw * 180) / Math.PI).toFixed(1)})`;
                } },
              ]}
            />
          );
        })}
        {/* The player's car */}
        <rect x={-CAR_W / 2} y={-CAR_L / 2} width={CAR_W} height={CAR_L} rx={0.6} fill="var(--color-lc-volt)" stroke="var(--color-lc-void)" strokeWidth={0.35 * u} />
      </svg>
    </HudReading>
  );
};

