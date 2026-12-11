"use client";

import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CarTelemetry } from "@/types/f1";
import { revLedBand, revLeds, type RevLedBand } from "@/lib/sim/rev-range";
import { displayLapNumber, HUD_GREEN, HUD_RED, HUD_SHIFT, HUD_YELLOW } from "../hud-format";
import { completedLap, type LapRecord } from "../third-party-data";
import { useHudModeRef } from "../hud-mode";
import type { HotTelemetrySource } from "../hot-hud-writer";

/**
 * Hooks and small pieces the third-party HUD layouts share: the laps driven this run, the fuel used per lap, the
 * session clock and the rev lights. Each layout draws them in its own look; the readings are the game's one set.
 * The run's readings are kept by `HudRunProvider`, which the HUD mounts above every style: hiding the HUD or switching
 * layout mid-race keeps the laps, the fuel use and the clock.
 */

/** Rev light band colours: the HUD's and the car wheel's one set of bands, from the colour tokens */
export const REV_BAND_COLOR: Record<RevLedBand, string> = {
  green: HUD_GREEN,
  yellow: HUD_YELLOW,
  red: HUD_RED,
  shift: HUD_SHIFT,
};

/**
 * `count` rev lights at the car's rpm, lit by the one rule the HUD, the wheel and the pad share (`revLeds`): which are
 * on, and each light's colour (every light in the shift colour at the shift point)
 */
export function revLights(rpm: number, revRange: readonly [number, number], count: number) {
  const { lit, atShift } = revLeds(rpm, revRange, count);
  return {
    lit,
    atShift,
    on: (i: number) => atShift || i < lit,
    color: (i: number) => (atShift ? HUD_SHIFT : REV_BAND_COLOR[revLedBand(i, count)]),
  };
}

/** The laps kept for the layouts to list (each shows as many as it has room for) */
const LAPS_KEPT = 12;

/**
 * Seconds on track this run, ticking once a second: a restart starts again from zero, and the clock stops while the
 * game is paused or in a replay (the HUD hidden), as the session's own time does
 */
function useRunClock(runId: number): number {
  const mode = useHudModeRef();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    const id = window.setInterval(() => {
      if (mode.current !== "hidden") setSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [runId, mode]);
  return seconds;
}

interface HudRun {
  laps: readonly LapRecord[];
  fuelPerLapKg: number | null;
  startFuelKg: number;
  sessionS: number;
  lapBase: number;
}

const HudRunContext = createContext<HudRun>({ laps: [], fuelPerLapKg: null, startFuelKg: 0, sessionS: 0, lapBase: 0 });

/**
 * Keeps the run's laps, fuel use, clock, and session lap baseline for every HUD layout and panel. Mounted by the HUD
 * above every style and kept while the HUD is hidden, so neither the HUD button nor a layout switch resets them.
 *
 * When `source` is provided, subscribes directly to the telemetry store and only updates React state when run-lifetime
 * values (completed laps, fuel average, start fuel, run id, or lap base) actually change.
 */
export function HudRunProvider({
  t,
  source,
  sessionSeq = 0,
  children,
}: {
  t: CarTelemetry;
  source?: HotTelemetrySource | null;
  sessionSeq?: number;
  children: React.ReactNode;
}) {
  const initial = source ? source.getSnapshot() : t;
  const [runId, setRunId] = useState(() => initial.runId ?? 0);
  const [laps, setLaps] = useState<LapRecord[]>([]);
  const [fuelPerLapKg, setFuelPerLapKg] = useState<number | null>(null);
  const [startFuelKg, setStartFuelKg] = useState(() => initial.fuelKg);
  const [lapBase, setLapBase] = useState(() => Math.max(0, initial.lapCount - 1));

  const trackerRef = useRef({
    runId: initial.runId ?? 0,
    lapCount: initial.lapCount,
    completed: 0,
    sectors: [initial.sectorTimesMs[0], initial.sectorTimesMs[1], initial.sectorTimesMs[2]] as [number, number, number],
    fuelLapCount: initial.lapCount,
    fuelStartKg: null as number | null,
    fuelUsed: [] as number[],
    lastKg: initial.fuelKg,
    perLap: null as number | null,
    hasFuel: initial.fuelKg > 0,
    startFuel: initial.fuelKg,
    sessionSeq,
    lapBase: Math.max(0, initial.lapCount - 1),
  });

  // Synchronize sessionSeq changes synchronously so lapBase updates immediately on new sessions
  if (trackerRef.current.sessionSeq !== sessionSeq) {
    const snap = source ? source.getSnapshot() : t;
    const nextBase = Math.max(0, snap.lapCount - 1);
    trackerRef.current.sessionSeq = sessionSeq;
    trackerRef.current.lapBase = nextBase;
    if (nextBase !== lapBase) setLapBase(nextBase);
  }

  const processCommit = useRef((next: CarTelemetry) => {
    const st = trackerRef.current;
    const nextRunId = next.runId ?? 0;

    // 1. Run id change: reset laps, fuel tracking, start fuel, and clock
    if (st.runId !== nextRunId) {
      st.runId = nextRunId;
      st.lapCount = next.lapCount;
      st.completed = 0;
      st.sectors = [next.sectorTimesMs[0], next.sectorTimesMs[1], next.sectorTimesMs[2]];
      st.fuelLapCount = next.lapCount;
      st.fuelStartKg = null;
      st.fuelUsed = [];
      st.lastKg = next.fuelKg;
      st.perLap = null;
      st.hasFuel = next.fuelKg > 0;
      st.startFuel = next.fuelKg;
      setRunId(nextRunId);
      setLaps([]);
      setFuelPerLapKg(null);
      setStartFuelKg(next.fuelKg);
    } else {
      // 2. Lap records (copy sector values, never retain rotating array reference)
      if (next.lapCount > st.lapCount && next.lastLapTimeMs && next.lastLapTimeMs > 0) {
        st.completed += 1;
        const rec = completedLap(st.completed, next.lastLapTimeMs, st.sectors, next.lastLapValid !== false);
        setLaps((prev) => [rec, ...prev].slice(0, LAPS_KEPT));
      }
      st.lapCount = next.lapCount;
      st.sectors[0] = next.sectorTimesMs[0];
      st.sectors[1] = next.sectorTimesMs[1];
      st.sectors[2] = next.sectorTimesMs[2];

      // 3. Fuel use per lap
      if (next.fuelKg > st.lastKg + 0.5) {
        st.fuelLapCount = next.lapCount;
        st.fuelStartKg = null;
        st.fuelUsed = [];
        st.lastKg = next.fuelKg;
        if (st.perLap !== null) {
          st.perLap = null;
          setFuelPerLapKg(null);
        }
      } else {
        st.lastKg = next.fuelKg;
        if (next.lapCount !== st.fuelLapCount) {
          if (st.fuelStartKg !== null && next.lapCount === st.fuelLapCount + 1) {
            const used = st.fuelStartKg - next.fuelKg;
            if (used > 0.01) {
              st.fuelUsed = [...st.fuelUsed, used].slice(-3);
              st.perLap = st.fuelUsed.reduce((a, b) => a + b, 0) / st.fuelUsed.length;
              setFuelPerLapKg(next.fuelKg > 0 ? st.perLap : null);
            }
          }
          st.fuelStartKg = next.fuelKg;
          st.fuelLapCount = next.lapCount;
        }
        const nowHasFuel = next.fuelKg > 0;
        if (nowHasFuel !== st.hasFuel) {
          st.hasFuel = nowHasFuel;
          setFuelPerLapKg(nowHasFuel ? st.perLap : null);
        }
      }

      // 4. Start fuel (only rises on refuel)
      if (next.fuelKg > st.startFuel) {
        st.startFuel = next.fuelKg;
        setStartFuelKg(next.fuelKg);
      }
    }

    // 5. Session lap baseline
    if (next.lapCount - 1 < st.lapBase) {
      st.lapBase = Math.max(0, next.lapCount - 1);
      setLapBase(st.lapBase);
    }
  });

  useEffect(() => {
    if (!source) return;
    processCommit.current(source.getSnapshot());
    return source.subscribe(() => {
      processCommit.current(source.getSnapshot());
    });
  }, [source]);

  useEffect(() => {
    if (source) return;
    processCommit.current(t);
  }, [source, t]);

  const sessionS = useRunClock(runId);
  const value = useMemo(
    () => ({ laps, fuelPerLapKg, startFuelKg, sessionS, lapBase }),
    [laps, fuelPerLapKg, startFuelKg, sessionS, lapBase],
  );
  return <HudRunContext.Provider value={value}>{children}</HudRunContext.Provider>;
}

/** Authoritative display lap number for any HUD widget (uses `race.lap` during races, session-anchored `lapCount` otherwise) */
export function useDisplayLap(t: Pick<CarTelemetry, "lapCount" | "race">): number {
  return displayLapNumber(t, useContext(HudRunContext).lapBase);
}

/** The laps completed this run, newest first, at most `max` */
export function useLapHistory(max = LAPS_KEPT): LapRecord[] {
  const { laps } = useContext(HudRunContext);
  return useMemo(() => laps.slice(0, max), [laps, max]);
}

/** Fuel used per lap (kg) over the last full laps; null until one has been measured, or on a car without fuel */
export function useFuelPerLap(): number | null {
  return useContext(HudRunContext).fuelPerLapKg;
}

/** Fuel on board when this run started (or at the last refuel) */
export function useStartFuel(): number {
  return useContext(HudRunContext).startFuelKg;
}

/** Seconds on track this run, paused with the game */
export function useSessionClock(): number {
  return useContext(HudRunContext).sessionS;
}
