"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchRaceWaiting, type RaceWaiting } from "@/lib/net/race-results";
import { RACE_JOIN_CUTOFF_MS } from "@/lib/net/race-schedule";
import { RACE_SERIES_IDS } from "@/lib/net/race-series";

/** How often the open races are asked for while the screen is up and the tab is visible */
const WAITING_POLL_MS = 30_000;

/** The last answer, kept over the menu's reloads (another circuit loads the whole scene again) */
let lastAnswer: RaceWaiting | null = null;

/** Whether the races are Race A, B and C, as the server last said; before it has answered, they are */
export const seriesRacesOn = (): boolean => lastAnswer === null || lastAnswer.series !== undefined;

/** An answer whose three races can all still be entered: one ask that fails doesn't take it off the screen */
const stillGood = (w: RaceWaiting | null): boolean => {
  const series = w?.series;
  return series !== undefined && RACE_SERIES_IDS.every((id) => series[id].startsMs - RACE_JOIN_CUTOFF_MS > Date.now());
};

/**
 * The open races and who is in them, asked again every half minute while `active`, and at once on `refresh()` (a race's
 * entries have closed). The last answer stays while not active. `answered`: the server has answered once, a refusal
 * included (then no stand-in lines are drawn)
 */
export function useRaceWaiting(active: boolean): { waiting: RaceWaiting | null; refresh: () => void; answered: boolean } {
  const [waiting, setWaiting] = useState<RaceWaiting | null>(lastAnswer);
  const [answered, setAnswered] = useState(lastAnswer !== null);
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void fetchRaceWaiting()
        .catch(() => null)
        .then((w) => {
          if (!live) return;
          if (w) lastAnswer = w;
          setWaiting((prev) => w ?? (stillGood(prev) ? prev : null));
          setAnswered(true);
        });
    };
    ask();
    const id = window.setInterval(ask, WAITING_POLL_MS);
    document.addEventListener("visibilitychange", ask);
    return () => {
      live = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [active, asked]);
  return { waiting, refresh, answered };
}
