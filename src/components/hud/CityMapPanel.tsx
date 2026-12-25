"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { StreetNetwork } from "@/lib/streets";
import { streetMarkers, type StreetMarker } from "@/lib/street-markers";
import { StreetHere, StreetShapes, watchStreetMap, type StreetShape } from "@/lib/street-map";
import { Card } from "@/components/ui";
import { STREET_COLOURS, STREET_MARK_PATHS } from "./styles/street-map-painter";

/** The drawing's longer side (its own units, about a px each on a large screen) and the room round the streets in it */
const SIDE = 720;
const PAD = 14;
/** The marks are a little larger than on the HUD's map, where they stand among fewer streets */
const MARK_SCALE = 1.25;

const SVG_NS = "http://www.w3.org/2000/svg";
const C = STREET_COLOURS;

/** The whole city fitted to the drawing, north at the top (the quick menu's map draws with it too) */
export class CityView {
  readonly width: number;
  readonly height: number;
  private readonly scale: number;
  constructor(private readonly bounds: StreetNetwork["bounds"]) {
    const w = bounds.maxX - bounds.minX;
    const h = bounds.maxZ - bounds.minZ;
    this.scale = (SIDE - 2 * PAD) / Math.max(w, h, 1);
    this.width = Math.round(w * this.scale + 2 * PAD);
    this.height = Math.round(h * this.scale + 2 * PAD);
  }
  x(x: number): number {
    return (x - this.bounds.minX) * this.scale + PAD;
  }
  y(z: number): number {
    return (z - this.bounds.minZ) * this.scale + PAD;
  }
  at(x: number, z: number): string {
    return `translate(${this.x(x).toFixed(1)} ${this.y(z).toFixed(1)}) scale(${MARK_SCALE})`;
  }
  path(shapes: readonly StreetShape[]): string {
    let d = "";
    for (const { points } of shapes) {
      for (let i = 0; i < points.length; i += 2) d += `${i === 0 ? "M" : "L"}${this.x(points[i]).toFixed(1)} ${this.y(points[i + 1]).toFixed(1)}`;
      d += "Z";
    }
    return d;
  }
}

const MARK_FILL: Record<StreetMarker["kind"], string> = { trap: C.trap, sprint: C.sprint, finish: C.light };
/** In the order the key lists them */
const MARK_KINDS = ["sprint", "trap", "finish"] as const satisfies readonly StreetMarker["kind"][];

/** One of the map's marks, about 0, 0, with the dark line that keeps it readable on a light street */
export const Mark: React.FC<{ kind: "car" | StreetMarker["kind"] }> = ({ kind }) =>
  kind === "finish" ? (
    <>
      <path d={STREET_MARK_PATHS.board} fill={C.ink} stroke={C.light} strokeWidth={3} strokeLinejoin="round" paintOrder="stroke" />
      <path d={STREET_MARK_PATHS.chequers} fill={C.light} />
    </>
  ) : (
    <path d={STREET_MARK_PATHS[kind]} fill={kind === "car" ? C.car : MARK_FILL[kind]} stroke={C.ink} strokeWidth={3} strokeLinejoin="round" paintOrder="stroke" />
  );

/**
 * The pause menu's map of a free-roam map: the whole city with north at the top, the street the car is on, the car and
 * what the HUD's map marks. It follows the session's drawn frames (street-map.ts): in a room the others drive on while
 * the menu is open.
 */
export const CityMapPanel: React.FC<{ net: StreetNetwork }> = ({ net }) => {
  const tx = useTranslations("hud.pauseMenu.map");
  const [view, shapes] = useMemo(() => [new CityView(net.bounds), new StreetShapes(net)] as const, [net]);
  const city = useMemo(() => {
    const d = view.path([...shapes.streets, ...shapes.junctions]);
    return (
      <>
        <path d={d} fill="none" stroke={C.edge} strokeWidth={3} strokeLinejoin="round" />
        <path d={d} fill={C.street} />
      </>
    );
  }, [view, shapes]);
  const [marks, setMarks] = useState(streetMarkers);
  const [here, setHere] = useState(-1);
  const [others, setOthers] = useState(false);
  const lit = useMemo(() => (here >= 0 ? view.path([shapes.streets[here]]) : ""), [view, shapes, here]);
  const carRef = useRef<SVGGElement | null>(null);
  const othersRef = useRef<SVGGElement | null>(null);

  useEffect(() => {
    const on = new StreetHere();
    return watchStreetMap((f) => {
      // (React leaves the page alone while these stay what they were)
      setMarks(streetMarkers());
      on.update(net, f.x, f.z, 1);
      setHere(on.id);
      setOthers(f.count > 0);
      carRef.current?.setAttribute("transform", `${view.at(f.x, f.z)} rotate(${((f.bearing * 180) / Math.PI).toFixed(1)})`);
      carRef.current?.removeAttribute("visibility");
      const dots = othersRef.current;
      if (!dots) return;
      while (dots.childElementCount > f.count) dots.lastElementChild!.remove();
      while (dots.childElementCount < f.count) {
        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("r", "4");
        dots.append(dot);
      }
      for (let i = 0; i < f.count; i++) {
        dots.children[i].setAttribute("transform", view.at(f.cars[i].x, f.cars[i].z));
        dots.children[i].setAttribute("fill", f.cars[i].color);
      }
    });
  }, [net, view]);

  const key: { id: "you" | "others" | StreetMarker["kind"]; sign: React.ReactNode }[] = [
    { id: "you", sign: <Mark kind="car" /> },
    ...(others ? [{ id: "others" as const, sign: <circle r={4} fill={C.light} stroke={C.ink} strokeWidth={3} paintOrder="stroke" /> }] : []),
    ...MARK_KINDS.filter((kind) => marks.some((m) => m.kind === kind)).map((kind) => ({ id: kind, sign: <Mark kind={kind} /> })),
  ];

  return (
    <Card title={tx("title")}>
      <div className="flex flex-col items-center gap-4 md:flex-row md:items-end md:justify-between">
        <svg
          viewBox={`0 0 ${view.width} ${view.height}`}
          role="img"
          aria-label={tx("mapLabel")}
          // The whole map stays in sight: a pad has nothing on it to scroll by
          className="h-auto max-h-[max(220px,calc(100dvh-25rem))] w-full min-w-0 flex-1 short:max-h-[max(180px,calc(100dvh-11rem))]"
        >
          {city}
          {lit ? <path d={lit} fill={C.here} /> : null}
          {MARK_KINDS.map((kind) => marks.map((m) => (m.kind === kind ? <g key={m.id} transform={view.at(m.x, m.z)}><Mark kind={kind} /></g> : null)))}
          <g ref={othersRef} stroke={C.ink} strokeWidth={3} paintOrder="stroke" />
          {/* Placed by the first frame */}
          <g ref={carRef} visibility="hidden">
            <Mark kind="car" />
          </g>
        </svg>
        <ul className="m-0 flex shrink-0 list-none flex-wrap gap-x-5 gap-y-2 p-0 md:flex-col">
          {key.map(({ id, sign }) => (
            <li key={id} className="flex items-center gap-2 text-lc-ui-sm text-lc-fog">
              <svg viewBox="-11 -11 22 22" aria-hidden className="size-5.5 shrink-0">
                {sign}
              </svg>
              {tx(id)}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
};
