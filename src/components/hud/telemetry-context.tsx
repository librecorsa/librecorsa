"use client";

import React, { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore } from "react";
import type { CarTelemetry } from "@/types/f1";
import type { HotTelemetrySource } from "./hot-hud-writer";
import { createHudStructGate } from "./hud-struct";

export type ScopedTelemetrySource = HotTelemetrySource;

export interface TelemetryContextValue {
  /** Live high-frequency telemetry store; null when callers pass `telemetry` props directly */
  source: ScopedTelemetrySource | null;
  /** Initial or fallback telemetry snapshot when `source` is absent */
  fallback: CarTelemetry;
}

const TelemetryContext = createContext<TelemetryContextValue | null>(null);

const noSubscribe = () => () => {};

/**
 * Provides the live `TelemetrySource` and fallback `CarTelemetry` to HUD subtrees without subscribing the HUD root
 * component itself to 20-30 Hz commits.
 */
export const TelemetryProvider: React.FC<{
  source: ScopedTelemetrySource | null;
  fallback: CarTelemetry;
  children: React.ReactNode;
}> = ({ source, fallback, children }) => {
  const value = useMemo<TelemetryContextValue>(() => ({ source, fallback }), [source, fallback]);
  return <TelemetryContext.Provider value={value}>{children}</TelemetryContext.Provider>;
};

export function useTelemetryContext(): TelemetryContextValue {
  const ctx = useContext(TelemetryContext);
  if (ctx === null) throw new Error("useTelemetryContext must be used inside TelemetryProvider");
  return ctx;
}

/**
 * Subscribes the calling component to every live telemetry commit when `source` is present, or returns `fallback` when
 * `source` is absent.
 */
export function useScopedTelemetry(): CarTelemetry {
  const { source, fallback } = useTelemetryContext();
  const subscribe = source?.subscribe ?? noSubscribe;
  const getFallback = useCallback(() => fallback, [fallback]);
  const getSnapshot = source ? source.getSnapshot : getFallback;
  const live = useSyncExternalStore(subscribe, getSnapshot, getFallback);
  return source ? live : fallback;
}

/**
 * Subscribes the calling component to a narrow slice of telemetry, re-rendering only when `isEqual(prev, next)` is
 * false. Works seamlessly in fallback mode when `source` is absent.
 */
export function useTelemetrySelector<T>(
  select: (t: CarTelemetry) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const { source, fallback } = useTelemetryContext();
  const selectRef = useRef(select);
  selectRef.current = select;
  const equalRef = useRef(isEqual);
  equalRef.current = isEqual;

  const cache = useRef<{
    hasValue: boolean;
    lastTelemetry: CarTelemetry | null;
    value: T;
  }>({
    hasValue: false,
    lastTelemetry: null,
    value: undefined as T,
  });

  const readFrom = useCallback((t: CarTelemetry): T => {
    const c = cache.current;
    if (c.hasValue && c.lastTelemetry === t) return c.value;
    const next = selectRef.current(t);
    c.lastTelemetry = t;
    if (c.hasValue && equalRef.current(c.value, next)) return c.value;
    c.hasValue = true;
    c.value = next;
    return next;
  }, []);

  const subscribe = source?.subscribe ?? noSubscribe;
  const getSnapshot = useCallback(() => readFrom(source ? source.getSnapshot() : fallback), [source, fallback, readFrom]);
  const getServerSnapshot = useCallback(() => readFrom(fallback), [fallback, readFrom]);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * Subscribes to live telemetry, optionally gated by `createHudStructGate` (for hot-writer layouts like Blade and Phone
 * HUD that update DOM leaves directly on pure driving ticks).
 */
export function useStructGatedTelemetry(gated: boolean): CarTelemetry {
  const { source, fallback } = useTelemetryContext();
  const subscribe = source?.subscribe ?? noSubscribe;
  const getFallback = useCallback(() => fallback, [fallback]);
  const liveSnapshot = source?.getSnapshot ?? getFallback;
  const gate = useRef<{ from: () => CarTelemetry; read: () => CarTelemetry } | null>(null);
  if (gate.current === null || gate.current.from !== liveSnapshot) {
    gate.current = { from: liveSnapshot, read: createHudStructGate(liveSnapshot) };
  }
  const live = useSyncExternalStore(subscribe, gated && source ? gate.current.read : liveSnapshot, getFallback);
  return source ? live : fallback;
}
