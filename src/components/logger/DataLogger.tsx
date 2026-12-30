"use client";

/**
 * The data logger: any two laps of the circuit side by side, one cursor along the lap driving every view. Speed and the
 * gap over distance always show; under them the zoomed driving line, more channels, or where the time goes corner by
 * corner. Play moves the cursor in lap time. The maths is in lib/sim/lap-trace.ts and lap-compare.ts.
 */
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { cornerLabel } from "@/components/hud/hud-format";
import { usePageHandler } from "@/components/menu/useFocusNav";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons/Icon";
import { Overlay } from "@/components/ui/Overlay";
import { Segmented } from "@/components/ui/Segmented";
import { Select } from "@/components/ui/Select";
import { cx } from "@/components/ui/styles";
import { useUnits } from "@/lib/settings/ui-prefs";
import { SPEED_LABEL } from "@/lib/settings/units";
import { listBestLaps } from "@/lib/sim/ghost-store";
import { buildLapChoices, lapKeyOf, opponentFor, ownBestAgainst, resolveSectorSplits, type LapChoice, type SessionLapEntry } from "@/lib/sim/lap-analysis";
import { compareLaps, gridIndex, lapNotices, type LapNotice, type Segment } from "@/lib/sim/lap-compare";
import { distanceAtTime, timeAtDistance } from "@/lib/sim/lap-trace";
import type { LapRecording, LeaderboardEntry } from "@/lib/sim/lap-types";
import type { BuiltTrackData } from "@/lib/track-data";
import type { TurnMetadata, VehicleModelId } from "@/types/f1";
import { CornersView } from "./CornersView";
import { createCursor, useCursor } from "./cursor";
import {
  drawChart,
  drawChartCursor,
  drawLineView,
  drawMap,
  drawMapCursor,
  drawScatter,
  drawScatterCursor,
  fitCircuit,
  placeAt,
  plotOf,
  scatterRange,
  sOf,
  type ChartMarks,
  type ChartSpec,
  type Side,
  type Span,
} from "./draw";
import { LapCard, LapGlyph, LapLine } from "./LapCard";
import { LapPicker } from "./LapPicker";
import { fetchBoardLap, loggerLap, ownLap, timedLengthOf, type LoggerLap } from "./laps";
import { Plot, type PlotProps } from "./Plot";
import { CHANNELS, channelSpec, gapSpec, speedSpec, type ChannelId } from "./specs";
import { formatDistance, formatLength, useGapWords, ValuesTable } from "./ValuesTable";

export interface DataLoggerProps {
  open: boolean;
  onClose: () => void;
  track: BuiltTrackData;
  trackName: string;
  turns: readonly TurnMetadata[];
  sectorSplitsM: readonly [number, number] | null;
  sessionLaps: readonly SessionLapEntry[];
  allTimeBest: LapRecording | null;
  latestLap: LapRecording | null;
  /** A board lap to set beside the player's best (a row's button); null for the player's own laps */
  board: LeaderboardEntry | null;
  vehicle: VehicleModelId;
  carName: (rec: Pick<LapRecording, "trackId" | "vehicle" | "mod" | "modCar">) => string;
}

type View = "line" | "charts" | "corners";
const VIEWS: readonly View[] = ["line", "charts", "corners"];
const ZOOMS = [1, 2, 4, 8, 16] as const;
/** Metres across the driving line view; 0 is the whole circuit */
const LINE_SPANS = [50, 100, 200, 400, 0] as const;
const RATES = ["0.25", "0.5", "1", "2", "4"] as const;
/** What a press of step moves the cursor by, in lap time (s) */
const STEP_S = 0.1;

interface SideState {
  lap: LoggerLap | null;
  status: "loading" | "failed" | null;
  /** The board row a board lap came from, for a retry */
  entry?: LeaderboardEntry;
}
const EMPTY: SideState = { lap: null, status: null };

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listen) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", listen);
      return () => m.removeEventListener("change", listen);
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export default function DataLogger({
  open,
  onClose,
  track,
  trackName,
  turns,
  sectorSplitsM,
  sessionLaps,
  allTimeBest,
  latestLap,
  board,
  vehicle,
  carName,
}: DataLoggerProps) {
  const tx = useTranslations("hud.dataLogger");
  const titleId = useId();
  const units = useUnits();
  const gapWords = useGapWords();
  const wide = useMedia("(min-width: 64rem) and (min-height: 36rem)");
  const roomy = useMedia("(min-width: 80rem) and (min-height: 36rem)");
  const narrow = useMedia("(max-width: 40rem)");
  // A phone held sideways: one line per lap and shorter charts, so the charts show without a scroll
  const low = useMedia("(max-height: 32rem)") && !narrow;

  const { lengthM } = timedLengthOf(track);
  const cursor = useMemo(() => createCursor(lengthM), [lengthM]);
  const splits = useMemo(() => resolveSectorSplits(lengthM, sectorSplitsM).splitsM, [lengthM, sectorSplitsM]);
  const corners = useMemo(() => turns.filter((t) => t.sApprox > 0 && t.sApprox < lengthM).sort((a, b) => a.sApprox - b.sApprox), [turns, lengthM]);

  const [sides, setSides] = useState<Record<Side, SideState>>({ a: EMPTY, b: EMPTY });
  const [own, setOwn] = useState<LapChoice[] | null>(null);
  const [picking, setPicking] = useState<Side | null>(null);
  const [view, setView] = useState<View>("line");
  const [slots, setSlots] = useState<readonly ChannelId[]>(["throttle", "brake", "steering"]);
  const [zoom, setZoom] = useState<number>(1);
  const [windowFrom, setWindowFrom] = useState(0);
  const [lineSpan, setLineSpan] = useState<number>(100);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<(typeof RATES)[number]>("1");
  const loads = useRef({ a: 0, b: 0 });

  const putLap = (side: Side, lap: LoggerLap | null) => {
    loads.current[side]++;
    setSides((s) => ({ ...s, [side]: { lap, status: null } }));
  };
  const loadBoard = (side: Side, entry: LeaderboardEntry) => {
    const mine = ++loads.current[side];
    setSides((s) => ({ ...s, [side]: { lap: null, status: "loading", entry } }));
    void (entry.id ? fetchBoardLap(entry.id) : Promise.resolve(null)).then((rec) => {
      if (loads.current[side] !== mine) return;
      const lap = rec && loggerLap(rec, track, "board", { driver: entry.name, key: `board:${entry.id}` });
      setSides((s) => ({ ...s, [side]: lap ? { lap, status: null } : { lap: null, status: "failed", entry } }));
    });
  };

  // The player's own laps, and the two to start with (the logger is mounted anew for each opening)
  useEffect(() => {
    let live = true;
    void listBestLaps(track.id)
      .catch(() => [] as LapRecording[])
      .then((saved) => {
        if (!live) return;
        const built = buildLapChoices({
          sessionLaps: sessionLaps.filter((e) => e.recording.trackId === track.id),
          allTimeBest: allTimeBest?.trackId === track.id ? allTimeBest : null,
          latestLap: latestLap?.trackId === track.id ? latestLap : null,
          savedBests: saved,
        });
        setOwn(built.choices);
        const lapOf = (rec: LapRecording | null) => {
          const choice = rec && built.choices.find((c) => lapKeyOf(c.recording) === lapKeyOf(rec));
          return choice ? ownLap(choice, track) : null;
        };
        if (board) {
          putLap("a", lapOf(ownBestAgainst(board.vehicle, built.choices)));
          loadBoard("b", board);
        } else {
          const a = built.choices.find((c) => c.id === built.defaultCmpId)?.recording ?? null;
          putLap("a", lapOf(a));
          putLap("b", lapOf(a && opponentFor(a, built.choices)));
        }
      });
    return () => {
      live = false;
    };
    // Once: what it opened with
  }, []);

  const { lap: lapA } = sides.a;
  const { lap: lapB } = sides.b;
  const traceA = lapA?.trace ?? null;
  const traceB = lapB?.trace ?? null;
  const lead = traceA ?? traceB;
  const cmp = useMemo(
    () =>
      compareLaps(
        lapA ? { trace: lapA.trace, sectorTimesMs: lapA.rec.sectorTimesMs } : null,
        lapB ? { trace: lapB.trace, sectorTimesMs: lapB.rec.sectorTimesMs } : null,
        { lengthM, turns: corners, sectorSplitsM: splits },
      ),
    [lapA, lapB, lengthM, corners, splits],
  );
  const notices = lapNotices(lapA, lapB);
  const scatterMax = useMemo(() => scatterRange([traceA, traceB]), [traceA, traceB]);

  // The charts' window along the lap
  const spanM = lengthM / zoom;
  const from = clamp(windowFrom, 0, lengthM - spanM);
  const span: Span = { from, to: from + spanM };
  const dragging = useRef(false);
  useCursor(cursor, (s) => {
    if (zoom === 1 || dragging.current) return;
    const margin = spanM * 0.08;
    if (s < span.from + margin || s > span.to - margin) setWindowFrom(clamp(s - spanM * (playing ? 0.12 : 0.5), 0, lengthM - spanM));
  });
  /** Zooms by steps, holding the point at `s` (the cursor) where it is in the window */
  const zoomBy = (step: number, s = cursor.get()) => {
    const next = ZOOMS[clamp(ZOOMS.indexOf(zoom as (typeof ZOOMS)[number]) + step, 0, ZOOMS.length - 1)];
    if (next === zoom) return;
    const rel = s >= span.from && s <= span.to ? (s - span.from) / spanM : 0.5;
    setZoom(next);
    setWindowFrom(clamp(s - rel * (lengthM / next), 0, lengthM - lengthM / next));
  };
  const zoomLine = (step: number) => {
    const i = LINE_SPANS.indexOf(lineSpan as (typeof LINE_SPANS)[number]);
    setLineSpan(LINE_SPANS[clamp(i - step, 0, LINE_SPANS.length - 1)]);
  };

  // Play: the cursor moves as lap A (else B) did, in its time
  useEffect(() => {
    // (closed, it stays mounted for its way out)
    if (!open || !playing || !lead) return;
    let raf = 0;
    let last = performance.now();
    let time = timeAtDistance(lead, cursor.get());
    if (time >= lead.timeS - 0.05) time = 0;
    let put = -1;
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      // Moved by hand meanwhile: carry on from there
      if (put >= 0 && Math.abs(cursor.get() - put) > 0.5) time = timeAtDistance(lead, cursor.get());
      time = Math.min(lead.timeS, time + dt * Number(rate));
      cursor.set(distanceAtTime(lead, time));
      put = cursor.get();
      if (time >= lead.timeS) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, playing, rate, lead, cursor]);

  const togglePlay = () => setPlaying((p) => (lead ? !p : false));
  const moveTo = (s: number) => {
    setPlaying(false);
    cursor.set(s);
  };
  const step = (dir: 1 | -1) => {
    if (!lead) return;
    moveTo(distanceAtTime(lead, clamp(timeAtDistance(lead, cursor.get()) + dir * STEP_S, 0, lead.timeS)));
  };
  const toCorner = (dir: 1 | -1) => {
    const s = cursor.get();
    const next = dir > 0 ? corners.find((c) => c.sApprox > s + 10) : [...corners].reverse().find((c) => c.sApprox < s - 10);
    moveTo(next ? next.sApprox : dir > 0 ? lengthM : 0);
  };
  const panelRef = useRef<HTMLDivElement>(null);
  usePageHandler(panelRef, (dir) => {
    toCorner(dir);
    return true;
  });
  const bodyRef = useRef<HTMLDivElement>(null);
  const pickSegment = (segment: Segment) => {
    moveTo(segment.turn ? segment.apex : 0);
    const length = segment.to - segment.from;
    const z = [...ZOOMS].reverse().find((v) => lengthM / v >= length * 1.15) ?? 1;
    setZoom(z);
    setWindowFrom(clamp(segment.from - (lengthM / z - length) / 2, 0, lengthM - lengthM / z));
    setLineSpan(100);
    setView("line");
    bodyRef.current?.scrollTo({ top: 0 });
  };
  const nextView = (dir: 1 | -1) => setView((v) => VIEWS[clamp(VIEWS.indexOf(v) + dir, 0, VIEWS.length - 1)]);

  const marks: ChartMarks = useMemo(
    () => ({
      corners: corners.map((c) => ({ s: c.sApprox, number: c.number })),
      sectors: splits,
      sectorLabels: [tx("sectorShort", { sector: 2 }), tx("sectorShort", { sector: 3 })],
    }),
    [corners, splits, tx],
  );
  const distanceLabel = (m: number) => formatDistance(m, units.speed, spanM < 1500 ? 2 : 1);

  /** Pointer scrubbing and pinch zoom on a distance chart */
  const pointers = useRef(new Map<number, number>());
  const pinch = useRef<number | null>(null);
  const atPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (el.clientWidth / (rect.width || 1));
    return sOf(plotOf({ w: el.clientWidth, h: el.clientHeight }), span, x);
  };
  const lift = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    pinch.current = null;
    if (pointers.current.size === 0) dragging.current = false;
  };
  const chartPointer = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      pointers.current.set(e.pointerId, e.clientX);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      dragging.current = true;
      moveTo(atPointer(e));
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, e.clientX);
      if (pointers.current.size === 2) {
        const [p, q] = [...pointers.current.values()];
        const d = Math.abs(p - q) || 1;
        if (pinch.current === null) pinch.current = d;
        else if (d > pinch.current * 1.4 || d < pinch.current / 1.4) {
          zoomBy(d > pinch.current ? 1 : -1);
          pinch.current = d;
        }
        return;
      }
      // A mouse moving over a still chart carries the cursor; a finger or a held button drags it
      if (dragging.current) cursor.set(atPointer(e));
      else if (e.pointerType === "mouse" && !playing) cursor.set(atPointer(e));
    },
    onPointerUp: lift,
    onPointerCancel: lift,
  };

  // The wheel zooms the charts round the pointer, where the page under them has nothing to scroll
  const chartsRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef({ zoomBy, span });
  zoomRef.current = { zoomBy, span };
  useEffect(() => {
    const el = chartsRef.current;
    if (!el || !wide) return;
    let turned = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      turned += e.deltaY;
      if (Math.abs(turned) < 60) return;
      const rect = el.getBoundingClientRect();
      const x = (e.clientX - rect.left) * (el.clientWidth / (rect.width || 1));
      zoomRef.current.zoomBy(turned < 0 ? 1 : -1, sOf(plotOf({ w: el.clientWidth, h: 0 }), zoomRef.current.span, x));
      turned = 0;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [wide, !!lead]);

  const chart = (spec: ChartSpec): Pick<PlotProps, "cursor" | "draw" | "drawCursor"> & typeof chartPointer => ({
    cursor,
    draw: (c) => drawChart(c, cmp, span, spec, marks),
    drawCursor: (c, s) => drawChartCursor(c, cmp, span, spec, s),
    ...chartPointer,
  });
  const chartClass = "touch-pan-y cursor-crosshair rounded-lc-nub bg-lc-well";

  // The read-out of the gap over its chart
  const gapOut = useRef<HTMLElement>(null);
  useCursor(cursor, (s) => {
    const el = gapOut.current;
    if (el) el.textContent = cmp.gap ? gapWords(cmp.gap[gridIndex(cmp.s, s)]) : "";
  });

  const noticeText = (n: LapNotice): string => {
    const lap = "side" in n && n.side !== "both" ? (n.side === "a" ? tx("lapA") : tx("lapB")) : "";
    switch (n.kind) {
      case "cars":
        return tx("notice.cars");
      case "versions":
        return tx("notice.versions");
      case "surface":
        return tx("notice.surface");
      case "old":
        return n.side === "both" ? tx("notice.oldBoth") : tx("notice.old", { lap });
      case "unknown":
        return tx("notice.unknown", { lap });
      case "layout":
        return tx("notice.layout", { lap });
      case "invalid":
        return tx("notice.invalid", { lap });
    }
  };

  const card = (side: Side) => {
    const s = sides[side];
    return (
      <LapCard
        side={side}
        lap={s.lap}
        status={own === null ? "loading" : s.status}
        carName={s.lap ? carName(s.lap.rec) : ""}
        onChoose={() => setPicking(side)}
        onRetry={() => s.entry && loadBoard(side, s.entry)}
        compact={!wide}
        row={low}
      />
    );
  };
  const swap = () => {
    loads.current.a++;
    loads.current.b++;
    setSides((s) => ({ a: s.b, b: s.a }));
  };
  const lapsArea = low ? (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
      {card("a")}
      <IconButton size="sm" variant="ghost" icon={<Icon name="swap" />} aria-label={tx("swap")} title={tx("swap")} disabled={!lapA && !lapB} onClick={swap} />
      {card("b")}
    </div>
  ) : (
    <div className={wide ? "flex flex-col gap-2" : "grid grid-cols-2 gap-2"}>
      {card("a")}
      {card("b")}
      <Button
        size="sm"
        variant="ghost"
        icon={<Icon name="swap" />}
        className={wide ? "" : "col-span-2"}
        disabled={!lapA && !lapB}
        onClick={swap}
      >
        {tx("swap")}
      </Button>
    </div>
  );
  const noticesArea = notices.length ? (
    <ul aria-label={tx("notices")} className="m-0 flex list-none flex-col gap-1.5 p-0">
      {notices.map((n, i) => (
        <li key={i} className="flex items-start gap-1.5 rounded-lc-nub border border-lc-caution/40 bg-lc-caution/10 px-2 py-1.5 text-lc-caption text-lc-chalk">
          <Icon name="warning" size="sm" className="mt-0.5 shrink-0 text-lc-caution" />
          <span className="min-w-0">{noticeText(n)}</span>
        </li>
      ))}
    </ul>
  ) : null;

  const legend = (
    <span className="flex items-center gap-3 text-lc-micro text-lc-fog">
      {(["a", "b"] as const).map((side) =>
        (side === "a" ? traceA : traceB) ? (
          <span key={side} className="inline-flex items-center gap-1.5">
            <LapLine side={side} />
            <LapGlyph side={side} className="size-2!" />
            {side === "a" ? tx("lapA") : tx("lapB")}
          </span>
        ) : null,
      )}
    </span>
  );
  const chartTitle = (title: string, extra?: React.ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-x-3 px-1 text-lc-caption">
      <span className="lc-label text-lc-slate">{title}</span>
      {extra}
    </div>
  );

  const speedChart = (
    <div className={cx("flex min-h-0 flex-col gap-0.5", wide ? "min-h-[118px] flex-[3]" : low ? "h-32 shrink-0" : "h-40 shrink-0")}>
      {chartTitle(tx("speedTitle", { unit: SPEED_LABEL[units.speed] }), legend)}
      <Plot {...chart(speedSpec(cmp, units.speed))} role="img" aria-label={tx("speedTitle", { unit: SPEED_LABEL[units.speed] })} className={cx("flex-1", chartClass)} />
    </div>
  );
  const gapChart = (
    <div className={cx("flex min-h-0 flex-col gap-0.5", wide ? "min-h-[74px] flex-[1.6]" : low ? "h-24 shrink-0" : "h-28 shrink-0")}>
      {chartTitle(tx("gapTitle"), <bdi ref={gapOut} className="lc-mono text-lc-micro text-lc-chalk" />)}
      {cmp.gap ? (
        <Plot {...chart(gapSpec(cmp, distanceLabel))} role="img" aria-label={tx("gapTitle")} className={cx("flex-1", chartClass)} />
      ) : (
        <p className="m-0 flex flex-1 items-center justify-center rounded-lc-nub bg-lc-well px-3 text-center text-lc-caption text-lc-slate">{tx("onlyOne")}</p>
      )}
    </div>
  );

  const mapArea = (
    <Plot
      cursor={cursor}
      role="img"
      aria-label={tx("map")}
      className={cx("touch-none cursor-pointer rounded-lc-nub bg-lc-well", wide ? "h-40 shrink-0" : low ? "h-56" : "aspect-square")}
      draw={(c) => drawMap(c, { track, lengthM }, cmp)}
      drawCursor={(c, s) => drawMapCursor(c, { track, lengthM }, traceA, traceB, s)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setPlaying(false);
        nearestOnMap(e);
      }}
      onPointerMove={(e) => {
        if (e.buttons) nearestOnMap(e);
      }}
    />
  );
  function nearestOnMap(e: React.PointerEvent<HTMLDivElement>) {
    if (!lead) return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const k = el.clientWidth / (rect.width || 1);
    const view = fitCircuit({ w: el.clientWidth, h: el.clientHeight }, track, 10);
    const wx = ((e.clientX - rect.left) * k - view.x(0)) / view.scale;
    const wz = ((e.clientY - rect.top) * k - view.y(0)) / view.scale;
    let best = 0;
    let d = Infinity;
    for (let i = 0; i < lead.x.length; i++) {
      const off = (lead.x[i] - wx) ** 2 + (lead.z[i] - wz) ** 2;
      if (off < d) {
        d = off;
        best = i;
      }
    }
    cursor.set(lead.d[best]);
  }
  const scatterArea = (
    <Plot
      cursor={cursor}
      role="img"
      aria-label={tx("gForce")}
      className={cx("rounded-lc-nub bg-lc-well", wide ? "h-52 shrink-0" : low ? "h-56" : "aspect-square")}
      draw={(c) => drawScatter(c, traceA, traceB, scatterMax, { accelerate: tx("accelerate"), brake: tx("braking"), left: tx("left"), right: tx("right") })}
      drawCursor={(c, s) => drawScatterCursor(c, traceA, traceB, scatterMax, s)}
    />
  );

  /** The line view moves with a drag: the road follows the finger along the lap */
  const lineDrag = useRef<{ x: number; y: number; id: number } | null>(null);
  const linePointers = useRef(new Map<number, { x: number; y: number }>());
  const linePinch = useRef<number | null>(null);
  const lineLift = (e: React.PointerEvent) => {
    linePointers.current.delete(e.pointerId);
    linePinch.current = null;
    if (lineDrag.current?.id === e.pointerId) lineDrag.current = null;
  };
  const lineView = (
    <div className={cx("relative flex flex-col", wide ? "min-h-0 flex-1" : low ? "h-60 shrink-0" : "h-80 shrink-0")}>
      <Plot
        cursor={cursor}
        role="img"
        aria-label={tx("view.line")}
        className="flex-1 touch-none cursor-grab rounded-lc-nub bg-lc-well active:cursor-grabbing"
        drawCursor={(c, s) => drawLineView(c, { track, lengthM }, traceA, traceB, s, lineSpan, marks.corners, units.speed)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          linePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          lineDrag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
          setPlaying(false);
        }}
        onPointerMove={(e) => {
          if (linePointers.current.has(e.pointerId)) linePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (linePointers.current.size === 2) {
            const [p, q] = [...linePointers.current.values()];
            const d = Math.hypot(p.x - q.x, p.y - q.y) || 1;
            if (linePinch.current === null) linePinch.current = d;
            else if (d > linePinch.current * 1.4 || d < linePinch.current / 1.4) {
              zoomLine(d > linePinch.current ? 1 : -1);
              linePinch.current = d;
            }
            return;
          }
          const start = lineDrag.current;
          if (!start || start.id !== e.pointerId || !lead) return;
          const el = e.currentTarget;
          const k = el.clientWidth / (el.getBoundingClientRect().width || 1);
          const scale = Math.min(el.clientWidth, el.clientHeight) / (lineSpan || lengthM / 3);
          const at = placeAt(lead, cursor.get());
          const along = ((e.clientX - start.x) * Math.cos(at.angle) + (e.clientY - start.y) * Math.sin(at.angle)) * k;
          cursor.set(cursor.get() - along / scale);
          lineDrag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerUp={lineLift}
        onPointerCancel={lineLift}
        onWheel={(e) => {
          if (wide && e.deltaY) zoomLine(e.deltaY < 0 ? 1 : -1);
        }}
      />
      <div className="absolute end-2 top-2 flex gap-1">
        <IconButton size="sm" variant="secondary" icon={<Icon name="zoomIn" />} aria-label={tx("lineZoomIn")} aria-disabled={lineSpan === LINE_SPANS[0] || undefined} onClick={() => zoomLine(1)} />
        <IconButton
          size="sm"
          variant="secondary"
          icon={<Icon name="zoomOut" />}
          aria-label={tx("lineZoomOut")}
          aria-disabled={lineSpan === 0 || undefined}
          onClick={() => zoomLine(-1)}
        />
      </div>
      <p className="m-0 px-1 pt-1 text-lc-micro text-lc-slate">{tx("lineNote")}</p>
    </div>
  );

  const channelName = (channel: ChannelId) =>
    channel === "steering" ? tx("steeringTitle") : channel === "throttle" || channel === "brake" ? `${tx(`channel.${channel}`)} (%)` : tx(`channel.${channel}`);
  const channelChart = (channel: ChannelId, className: string) => (
    <Plot {...chart(channelSpec(cmp, channel))} role="img" aria-label={tx(`channel.${channel}`)} className={cx(className, chartClass)} />
  );
  // Wide: three charts, each with its own picker, so no channel is behind a scroll the pad can't reach. Narrow: all of
  // them down the page
  const channelsView = wide ? (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
      {slots.map((channel, i) => (
        <div key={i} className="flex min-h-24 flex-1 flex-col gap-0.5">
          <Select
            compact
            className="self-start pointer-coarse:h-11"
            aria-label={`${tx("view.charts")} ${i + 1}`}
            value={channel}
            onChange={(v) => setSlots((all) => all.map((c, k) => (k === i ? (v as ChannelId) : c)))}
            options={CHANNELS.map((c) => ({ id: c, label: channelName(c) }))}
          />
          {channelChart(channel, "min-h-0 flex-1")}
        </div>
      ))}
    </div>
  ) : (
    <div className="flex flex-col gap-2">
      {CHANNELS.map((channel) => (
        <div key={channel} className="flex shrink-0 flex-col gap-0.5">
          {chartTitle(channelName(channel))}
          {channelChart(channel, "h-24")}
        </div>
      ))}
    </div>
  );

  const viewArea =
    view === "line" ? (
      lineView
    ) : view === "charts" ? (
      channelsView
    ) : (
      <div className={cx(wide ? "min-h-0 flex-1 overflow-y-auto pe-1" : "")}>
        <CornersView cmp={cmp} onPick={pickSegment} />
      </div>
    );

  // The scrubber follows the cursor without a render
  const slider = useRef<HTMLInputElement>(null);
  const distanceOut = useRef<HTMLSpanElement>(null);
  useCursor(cursor, (s) => {
    const el = slider.current;
    if (el) {
      const v = String(Math.round(s));
      if (el.value !== v) el.value = v;
      el.style.setProperty("--lc-fill", `${(s / lengthM) * 100}%`);
      el.setAttribute("aria-valuetext", formatLength(s, units.speed));
    }
    if (distanceOut.current) distanceOut.current.textContent = formatLength(s, units.speed);
  });
  const jumpOptions = [
    { id: "0", label: tx("jumpStart") },
    { id: String(Math.round(splits[0])), label: tx("sectorName", { sector: 2 }) },
    { id: String(Math.round(splits[1])), label: tx("sectorName", { sector: 3 }) },
    ...corners.map((c) => ({ id: String(Math.round(c.sApprox)), label: cornerLabel(c.number, c.name)?.full ?? String(c.number) })),
  ].filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i);

  const transport = (
    <footer className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-lc-line px-3 py-2">
      <div className="flex items-center gap-1" dir="ltr">
        <IconButton size="sm" variant="secondary" icon={<Icon name="skipBack" />} aria-label={tx("previousCorner")} title={tx("previousCorner")} onClick={() => toCorner(-1)} />
        <IconButton size="sm" variant="secondary" icon={<Icon name="stepBack" />} aria-label={tx("stepBack")} title={tx("stepBack")} onClick={() => step(-1)} />
        <IconButton
          size="sm"
          variant="primary"
          data-nav-default=""
          icon={<Icon name={playing ? "pause" : "play"} />}
          aria-label={playing ? tx("pause") : tx("play")}
          onClick={togglePlay}
        />
        <IconButton size="sm" variant="secondary" icon={<Icon name="stepForward" />} aria-label={tx("stepForward")} title={tx("stepForward")} onClick={() => step(1)} />
        <IconButton size="sm" variant="secondary" icon={<Icon name="skip" />} aria-label={tx("nextCorner")} title={tx("nextCorner")} onClick={() => toCorner(1)} />
      </div>
      <Select
        aria-label={tx("rate")}
        compact
        className="pointer-coarse:h-11"
        value={rate}
        onChange={setRate}
        // Isolated, or right to left it reads ×1
        options={RATES.map((r) => ({ id: r, label: `\u2066${r}×\u2069` }))}
      />
      <span className="flex min-w-32 flex-1 items-center gap-2 max-sm:order-first max-sm:basis-full" dir="ltr">
        <input
          ref={slider}
          type="range"
          min={0}
          max={Math.round(lengthM)}
          step={5}
          defaultValue={0}
          data-big-step={50}
          aria-label={tx("position")}
          onChange={(e) => moveTo(Number(e.target.value))}
          className="lc-range min-w-0 flex-1"
        />
        <span ref={distanceOut} aria-hidden className="lc-mono w-16 text-end text-lc-caption text-lc-fog" />
      </span>
      <div className="flex items-center gap-1" dir="ltr" role="group" aria-label={tx("chartZoom")}>
        <IconButton size="sm" variant="secondary" icon={<Icon name="zoomOut" />} aria-label={tx("zoomOut")} aria-disabled={zoom === ZOOMS[0] || undefined} onClick={() => zoomBy(-1)} />
        <span className="lc-mono w-8 text-center text-lc-caption text-lc-fog" aria-live="polite">
          {zoom}×
        </span>
        <IconButton size="sm" variant="secondary" icon={<Icon name="zoomIn" />} aria-label={tx("zoomIn")} aria-disabled={zoom === ZOOMS[ZOOMS.length - 1] || undefined} onClick={() => zoomBy(1)} />
      </div>
      <Select
        aria-label={tx("jumpTo")}
        className="pointer-coarse:h-11"
        compact
        value=""
        placeholder={tx("jumpTo")}
        onChange={(v) => moveTo(Number(v))}
        options={jumpOptions}
      />
    </footer>
  );

  const empty = own !== null && !lapA && !lapB && !sides.a.status && !sides.b.status;

  return (
    <>
      <Overlay
        open={open}
        onDismiss={onClose}
        aria-labelledby={titleId}
        initialFocus={["[data-nav-default]", "[data-logger-close]"]}
        layerClassName="p-3 phone:p-0 pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
        navOptions={{ onPrevTab: () => nextView(-1), onNextTab: () => nextView(1), onAlt: togglePlay, onStart: togglePlay }}
        className="lc-glass flex h-full w-full max-w-[1600px] flex-col overflow-hidden rounded-lc-sheet text-lc-chalk shadow-lc-sheet [backdrop-filter:none]"
      >
        <div ref={panelRef} className="flex min-h-0 flex-1 flex-col">
          <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-lc-line px-3 py-2">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <h2 id={titleId} className="lc-h3 m-0 shrink-0">
                {tx("title")}
              </h2>
              <span className="truncate text-lc-caption text-lc-slate">{trackName}</span>
            </div>
            <Segmented
              aria-label={tx("views")}
              size="sm"
              className="max-sm:order-last max-sm:w-full"
              stretch={narrow}
              value={view}
              onChange={setView}
              options={VIEWS.map((v) => ({ id: v, label: tx(`view.${v}`) }))}
            />
            <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tx("close")} data-logger-close="" onClick={onClose} />
          </header>

          {empty ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
              <p className="m-0 max-w-[28rem] text-lc-ui text-lc-fog">{tx("empty")}</p>
              <Button variant="primary" data-nav-default="" icon={<Icon name="dataLogger" />} onClick={() => setPicking("a")}>
                {tx("chooseLap")}
              </Button>
            </div>
          ) : wide ? (
            <div
              className={cx(
                "grid min-h-0 flex-1 gap-3 p-3",
                roomy ? "grid-cols-[16rem_minmax(0,1fr)_14.5rem]" : "grid-cols-[15rem_minmax(0,1fr)]",
              )}
            >
              <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto pe-0.5">
                {lapsArea}
                {roomy ? null : <ValuesTable cursor={cursor} cmp={cmp} />}
                {mapArea}
                {roomy ? null : scatterArea}
              </aside>
              <div className="flex min-h-0 min-w-0 flex-col gap-2">
                {noticesArea}
                <div ref={chartsRef} className={cx("flex min-h-0 flex-col gap-2", view === "charts" ? "flex-[3.2]" : "flex-[4.6]")}>
                  {speedChart}
                  {gapChart}
                </div>
                <div className={cx("flex min-h-0 flex-col", view === "charts" ? "flex-[6]" : "flex-[5]")}>{viewArea}</div>
              </div>
              {roomy ? (
                <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto">
                  <ValuesTable cursor={cursor} cmp={cmp} />
                  {scatterArea}
                </aside>
              ) : null}
            </div>
          ) : (
            <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-2.5">
              {lapsArea}
              {noticesArea}
              <div ref={chartsRef} className="flex shrink-0 flex-col gap-2">
                {speedChart}
                {gapChart}
              </div>
              {viewArea}
              <ValuesTable cursor={cursor} cmp={cmp} />
              <div className="grid shrink-0 grid-cols-2 gap-2">
                {mapArea}
                {scatterArea}
              </div>
            </div>
          )}
          {empty ? null : transport}
        </div>
      </Overlay>
      {/* Closed from outside (a race starting, the pause ending), the logger takes its picker with it */}
      {open && picking ? (
        <LapPicker
          open
          side={picking}
          onClose={() => setPicking(null)}
          trackId={track.id ?? ""}
          own={own ?? []}
          vehicle={vehicle}
          carName={carName}
          onPickOwn={(choice) => {
            putLap(picking, ownLap(choice, track));
            setPicking(null);
          }}
          onPickBoard={(entry) => {
            loadBoard(picking, entry);
            setPicking(null);
          }}
          onPickFile={(rec) => {
            putLap(picking, loggerLap(rec, track, "file"));
            setPicking(null);
          }}
        />
      ) : null}
    </>
  );
}
