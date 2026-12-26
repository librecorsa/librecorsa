"use client";

/*
 * The Phone HUD's track map (off by default). The circuit is drawn once; the cars' dots are moved about ten times a
 * second straight from the live telemetry, with no React render behind them. A circuit taller than it is wide is drawn
 * a quarter turn round, about twice the size, as the box is wider than it is tall.
 */
import React, { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { CarTelemetry } from "@/types/f1";
import { HUD_VOLT } from "../hud-format";
import { useHudWriter } from "../hot-hud";
import { MapOutline, mapPoint, mapSpots, type HudMap } from "./hud-style-parts";

/** The least time between two moves of the dots (ms): every third tick of a 30 Hz store, ten moves a second */
export const PHONE_MAP_TICK_MS = 90;
/** The desktop map's line and dots, thicker: this one is small */
const WEIGHT = 1.8;
const PAD = 60 * WEIGHT;

/** What moving the dots needs of a node (an `SVGElement`, or the suite's stand-in) */
interface DotNode {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/**
 * Puts every dot where its car is (`data-car`: a rival's key, empty for the player). False when the cars on the
 * telemetry are not the ones drawn: one came or went, and the dots need drawing again
 */
export function movePhoneMapDots(dots: ArrayLike<DotNode>, map: HudMap, t: CarTelemetry): boolean {
  const spots = mapSpots(map, t);
  if (dots.length !== spots.length + 1) return false;
  const at = new Map<string, number>([["", t.trackProgress]]);
  for (const s of spots) at.set(s.key, s.p);
  for (let i = 0; i < dots.length; i++) {
    const node = dots[i];
    const progress = at.get(node.getAttribute("data-car") ?? "");
    if (progress === undefined) return false;
    const [x, y] = mapPoint(map, progress);
    const to = `translate(${x.toFixed(0)} ${y.toFixed(0)})`;
    if (node.getAttribute("transform") !== to) node.setAttribute("transform", to);
  }
  return true;
}

export const PhoneMap: React.FC<{ map: HudMap; t: CarTelemetry }> = ({ map, t }) => {
  const writer = useHudWriter();
  const dots = useRef<SVGGElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const now = writer ? writer.ctx.t : t;
  useLayoutEffect(() => {
    if (dots.current) movePhoneMapDots(dots.current.children, map, now);
  });
  useEffect(() => {
    if (!writer) return;
    let due = 0;
    return writer.onTick((c) => {
      const at = performance.now();
      if (at < due || !dots.current) return;
      due = at + PHONE_MAP_TICK_MS;
      if (!movePhoneMapDots(dots.current.children, map, c.t)) redraw();
    });
  }, [writer, map]);

  const turned = map.h > map.w;
  const [w, h] = turned ? [map.h, map.w] : [map.w, map.h];
  return (
    <svg viewBox={`${-PAD} ${-PAD} ${w + PAD * 2} ${h + PAD * 2}`} className="block size-full" aria-hidden>
      <g transform={turned ? `translate(0 ${map.w}) rotate(-90)` : undefined}>
        <MapOutline map={map} sectors={false} currentSector={undefined} sw={22 * WEIGHT} k={WEIGHT} outline="var(--color-lc-chalk)" />
        {/* The dots carry no position here: it is theirs to keep between renders */}
        <g ref={dots}>
          {mapSpots(map, now).map((e) => (
            <circle key={e.key} data-car={e.key} r={20 * WEIGHT} fill={e.color} stroke="var(--color-lc-void)" strokeWidth={7 * WEIGHT} />
          ))}
          <g data-car="">
            <circle r={46 * WEIGHT} fill={HUD_VOLT} opacity={0.22} />
            {/* A chalk ring keeps the player's volt dot apart from the line */}
            <circle r={36 * WEIGHT} fill="none" stroke="var(--color-lc-chalk)" strokeWidth={6 * WEIGHT} />
            <circle r={26 * WEIGHT} fill={HUD_VOLT} stroke="var(--color-lc-void)" strokeWidth={8 * WEIGHT} />
          </g>
        </g>
      </g>
    </svg>
  );
};
