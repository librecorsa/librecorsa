import React from "react";
import type { HudPreviewDraw } from "../hud-preview";
import { Lines, RevRow } from "../hud-preview";

/** The layout's hard plates: square, dark, faintly edged */
const PLATE = { fill: "var(--color-lc-carbon)", fillOpacity: 0.86, stroke: "var(--color-lc-keyline)", strokeWidth: 0.4 } as const;
const VOLT = "var(--color-lc-volt)";
const STRIPS = [
  ["var(--color-lc-ideal)", "var(--color-lc-ideal)", "var(--color-lc-caution)"],
  ["var(--color-lc-caution)", "var(--color-lc-ideal)", "var(--color-lc-ideal)"],
  ["var(--color-lc-cold)", "var(--color-lc-ideal)", "var(--color-lc-ideal)"],
  ["var(--color-lc-ideal)", "var(--color-lc-ideal)", "var(--color-lc-cold)"],
] as const;

/**
 * Telemetry: the car's readings down the left with the input trace under them, the four tyres down the right with the
 * g-g meter under them, the rev lights top centre, and the centre of the view clear
 */
export const draw: HudPreviewDraw = () => (
  <g>
    <RevRow x={62} y={3} w={36} n={12} lit={7} h={1.4} dots />
    {/* The car's plate: headed sections of label / value rows */}
    <rect x={3} y={3} width={32} height={66} {...PLATE} />
    {[5, 27, 41, 53].map((y) => (
      <rect key={y} x={5} y={y} width={9} height={1.4} fill={VOLT} />
    ))}
    <Lines x={5} y={8.5} w={28} n={7} gap={2.5} h={0.8} opacity={0.6} />
    <Lines x={5} y={30.5} w={28} n={4} gap={2.5} h={0.8} opacity={0.6} />
    <Lines x={5} y={44.5} w={28} n={3} gap={2.5} h={0.8} opacity={0.6} />
    <Lines x={5} y={56.5} w={28} n={4} gap={2.5} h={0.8} opacity={0.6} />
    {/* The input trace */}
    <rect x={3} y={71} width={32} height={16} {...PLATE} />
    <path d="M5 84 L12 84 L15 75 L22 75 L24 84 L33 84" fill="none" stroke="var(--color-lc-throttle)" strokeWidth={0.7} />
    <path d="M5 85 L14 85 L15.5 80 L19 85 L33 85" fill="none" stroke="var(--color-lc-brake)" strokeWidth={0.7} />
    {/* The tyres: three coloured strips and rows under each corner */}
    <rect x={117} y={3} width={40} height={60} {...PLATE} />
    {STRIPS.map((strips, c) => (
      <g key={c}>
        {strips.map((fill, s) => (
          <rect key={s} x={124 + (c % 2) * 19.5 + s * 4} y={8 + Math.floor(c / 2) * 27} width={3.5} height={5} fill={fill} />
        ))}
        <Lines x={119 + (c % 2) * 19.5} y={15.5 + Math.floor(c / 2) * 27} w={16} n={5} gap={2} h={0.6} opacity={0.55} />
      </g>
    ))}
    {/* The g-g meter and the radar */}
    <rect x={117} y={65} width={19.5} height={22} {...PLATE} />
    <circle cx={126.75} cy={76} r={8} fill="none" stroke="var(--color-lc-keyline)" strokeWidth={0.4} />
    <circle cx={129} cy={73.5} r={1.1} fill="var(--color-lc-amber)" />
    <rect x={137.5} y={65} width={19.5} height={22} {...PLATE} />
    <rect x={145.75} y={73} width={3} height={6} fill="var(--color-lc-chalk)" />
  </g>
);
