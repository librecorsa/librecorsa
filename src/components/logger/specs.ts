/**
 * What each of the data logger's distance charts plots: its range, gridlines and the two laps' values along the
 * comparison grid.
 */
import type { SpeedUnit } from "@/lib/settings/player-settings";
import { speedIn } from "@/lib/settings/units";
import type { LapComparison } from "@/lib/sim/lap-compare";
import type { LapGrid } from "@/lib/sim/lap-trace";
import type { ChartSpec, Side } from "./draw";

export type ChannelId = "throttle" | "brake" | "steering" | "gear" | "longG" | "latG";
export const CHANNELS: readonly ChannelId[] = ["throttle", "brake", "steering", "gear", "longG", "latG"];

const laps = (cmp: LapComparison): [Side, LapGrid][] => {
  const out: [Side, LapGrid][] = [];
  // B over A: where the two lie on each other, B's dashes still show both
  if (cmp.a) out.push(["a", cmp.a]);
  if (cmp.b) out.push(["b", cmp.b]);
  return out;
};

function extent(cmp: LapComparison, pick: (g: LapGrid) => ArrayLike<number>): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const [, g] of laps(cmp)) {
    const v = pick(g);
    for (let i = 0; i < v.length; i++) {
      if (v[i] < min) min = v[i];
      if (v[i] > max) max = v[i];
    }
  }
  return min <= max ? [min, max] : [0, 1];
}

export function speedSpec(cmp: LapComparison, unit: SpeedUnit): ChartSpec {
  const [lo, hi] = extent(cmp, (g) => g.speedKmh).map((v) => speedIn(v, unit));
  const step = hi - lo > 200 ? 100 : 50;
  const min = Math.max(0, Math.floor((lo - 5) / step) * step);
  const max = Math.ceil((hi + 5) / step) * step;
  const ticks = [];
  for (let v = min; v <= max; v += step) ticks.push({ v, label: String(v) });
  return { min, max, ticks, cornerLabels: true, lines: laps(cmp).map(([side, g]) => ({ side, value: (i) => speedIn(g.speedKmh[i], unit) })) };
}

/** The gap's limit either side of zero: the next round number above the largest gap */
export function gapLimit(cmp: LapComparison): number {
  let worst = 0;
  if (cmp.gap) for (const v of cmp.gap) worst = Math.max(worst, Math.abs(v));
  return [0.1, 0.2, 0.5, 1, 2, 3, 5, 10, 20, 30, 60, 120, 300].find((l) => l >= worst * 1.05) ?? Math.ceil(worst);
}

export function gapSpec(cmp: LapComparison, distanceLabel: (m: number) => string): ChartSpec {
  const limit = gapLimit(cmp);
  return {
    min: -limit,
    max: limit,
    ticks: [
      { v: limit, label: `+${limit}` },
      { v: 0, label: "0" },
      { v: -limit, label: `−${limit}` },
    ],
    fillToZero: true,
    distanceLabels: { format: distanceLabel },
    lines: cmp.gap ? [{ side: null, value: (i) => cmp.gap![i] }] : [],
  };
}

export function channelSpec(cmp: LapComparison, channel: ChannelId): ChartSpec {
  const lines = (pick: (g: LapGrid) => ArrayLike<number>, step?: boolean) => laps(cmp).map(([side, g]) => ({ side, step, value: (i: number) => pick(g)[i] }));
  switch (channel) {
    case "throttle":
    case "brake":
      return {
        min: 0,
        max: 1,
        ticks: [
          { v: 0, label: "0" },
          { v: 0.5, label: "50" },
          { v: 1, label: "100" },
        ],
        lines: lines((g) => (channel === "throttle" ? g.throttle : g.brake)),
      };
    case "steering":
      return {
        min: -1,
        max: 1,
        ticks: [
          { v: -1, label: "−100" },
          { v: 0, label: "0" },
          { v: 1, label: "+100" },
        ],
        lines: lines((g) => g.steer),
      };
    case "gear": {
      const top = Math.max(2, extent(cmp, (g) => g.gear)[1]);
      const ticks = [];
      for (let v = 1; v <= top; v += top > 6 ? 2 : 1) ticks.push({ v, label: String(v) });
      return { min: 0, max: top + 0.5, ticks, lines: lines((g) => g.gear, true) };
    }
    default: {
      const pick = (g: LapGrid) => (channel === "longG" ? g.longG : g.latG);
      const [lo, hi] = extent(cmp, pick);
      const limit = Math.max(1, Math.ceil(Math.max(-lo, hi) * 0.95));
      return {
        min: -limit,
        max: limit,
        ticks: [
          { v: limit, label: `+${limit}` },
          { v: 0, label: "0" },
          { v: -limit, label: `−${limit}` },
        ],
        lines: lines(pick),
      };
    }
  }
}
