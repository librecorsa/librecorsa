"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { mapSpanM, type QuickMenuState } from "@/lib/quick-menu/model";
import { StreetShapes, watchStreetMap } from "@/lib/street-map";
import type { StreetMarker } from "@/lib/street-markers";
import type { StreetNetwork } from "@/lib/streets";
import { CityView, Mark } from "./CityMapPanel";
import { STREET_COLOURS } from "./styles/street-map-painter";

const C = STREET_COLOURS;
/** The map shown is about this many drawing units of a mark across: what keeps a mark its size at every zoom */
const MARK_PX = 360;
const MARK_FILL_ORDER = ["finish", "trap", "sprint"] as const satisfies readonly StreetMarker["kind"][];

/**
 * The quick menu's map: the city round a cursor the D-pad moves, north at the top (the pause menu's drawing). Widest, the
 * whole city stands still and the cursor crosses it; closer, the map slides under a cursor in the middle.
 */
export const QuickMenuMap: React.FC<{
  net: StreetNetwork;
  map: QuickMenuState["map"];
  marks: readonly StreetMarker[];
  /** The mark the cursor has */
  picked: StreetMarker | null;
  /** A tap or a click: the cursor there (the track's own coordinates) */
  onPoint: (x: number, z: number) => void;
}> = ({ net, map, marks, picked, onPoint }) => {
  const tx = useTranslations("hud.pauseMenu.map");
  const [view, shapes] = useMemo(() => [new CityView(net.bounds), new StreetShapes(net)] as const, [net]);
  const city = useMemo(() => {
    const d = view.path([...shapes.streets, ...shapes.junctions]);
    return (
      <>
        <path d={d} fill="none" stroke={C.edge} strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <path d={d} fill={C.street} />
      </>
    );
  }, [view, shapes]);

  const unitsPerM = (view.x(net.bounds.minX + 1000) - view.x(net.bounds.minX)) / 1000;
  const whole = map.zoom === 0;
  const span = mapSpanM(map.zoom, net.bounds) * unitsPerM;
  const side = whole ? Math.max(view.width, view.height) : span;
  const centreX = whole ? view.width / 2 : view.x(map.x);
  const centreY = whole ? view.height / 2 : view.y(map.z);
  const k = side / MARK_PX;
  const at = (x: number, z: number) => `translate(${view.x(x).toFixed(1)} ${view.y(z).toFixed(1)}) scale(${k.toFixed(3)})`;

  const carRef = useRef<SVGGElement | null>(null);
  const atRef = useRef(at);
  atRef.current = at;
  const lastCar = useRef<{ x: number; z: number; bearing: number } | null>(null);
  const placeCar = () => {
    const car = lastCar.current;
    if (!car) return;
    carRef.current?.setAttribute("transform", `${atRef.current(car.x, car.z)} rotate(${((car.bearing * 180) / Math.PI).toFixed(1)})`);
    carRef.current?.removeAttribute("visibility");
  };
  useEffect(
    () =>
      watchStreetMap((f) => {
        lastCar.current = { x: f.x, z: f.z, bearing: f.bearing };
        placeCar();
      }),
    [],
  );
  // (a zoom or a move resizes the car's mark too)
  useEffect(placeCar);

  const cursorX = view.x(map.x);
  const cursorY = view.y(map.z);
  return (
    <svg
      viewBox={`${(centreX - side / 2).toFixed(1)} ${(centreY - side / 2).toFixed(1)} ${side.toFixed(1)} ${side.toFixed(1)}`}
      role="img"
      aria-label={tx("mapLabel")}
      className="block aspect-square w-full touch-none rounded-lc-row bg-lc-carbon short:aspect-auto short:h-[calc(100dvh-10rem)]"
      onPointerDown={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        // (the drawing is square, in the middle of a box that on a short screen is wider)
        const size = Math.min(box.width, box.height);
        const x = centreX + ((e.clientX - box.left - box.width / 2) / size) * side;
        const y = centreY + ((e.clientY - box.top - box.height / 2) / size) * side;
        onPoint(net.bounds.minX + (x - view.x(net.bounds.minX)) / unitsPerM, net.bounds.minZ + (y - view.y(net.bounds.minZ)) / unitsPerM);
      }}
    >
      {city}
      {MARK_FILL_ORDER.map((kind) =>
        marks.map((m) =>
          m.kind === kind ? (
            <g key={m.id} transform={at(m.x, m.z)}>
              <Mark kind={kind} />
            </g>
          ) : null,
        ),
      )}
      <g ref={carRef} visibility="hidden">
        <Mark kind="car" />
      </g>
      {picked ? <circle cx={view.x(picked.x)} cy={view.y(picked.z)} r={17 * k} fill="none" className="stroke-lc-volt" strokeWidth={3} vectorEffect="non-scaling-stroke" /> : null}
      {/* The cursor: four ticks round the middle, so the mark under it stays in sight */}
      <g transform={`translate(${cursorX.toFixed(1)} ${cursorY.toFixed(1)}) scale(${k.toFixed(3)})`} className="stroke-lc-volt" strokeWidth={3} strokeLinecap="round">
        <path d="M0 -28V-18M0 18V28M-28 0H-18M18 0H28" />
      </g>
    </svg>
  );
};
