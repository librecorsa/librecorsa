import { useSyncExternalStore } from "react";

/**
 * The holiday decorations of the home page and the main menu: a string of lights, a little snow and a greeting. They
 * run from 1 December to 7 January by the visitor's own calendar, every year, and are gone the day after without a
 * deploy. The visitor can turn them off for the season.
 */
export type HolidayGreeting = "holidays" | "christmas" | "newYear";

/** The season a day falls in, named by the year its December is in, and what the greeting says that day */
export function holidayOn(day: Date): { season: string; greeting: HolidayGreeting } | null {
  const month = day.getMonth() + 1;
  const date = day.getDate();
  const year = day.getFullYear();
  if (month === 12) return { season: String(year), greeting: date < 24 ? "holidays" : date <= 26 ? "christmas" : "newYear" };
  if (month === 1 && date <= 7) return { season: String(year - 1), greeting: "newYear" };
  return null;
}

/** Holds the season the decorations were turned off in: they are back the next year */
const OFF_KEY = "librecorsa.holidayOff";

/** `?holiday=2026-12-31` shows the page as on that day, turned off or not (nothing is saved) */
function previewDay(): Date | null {
  const asked = new URLSearchParams(window.location.search).get("holiday")?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return asked ? new Date(Number(asked[1]), Number(asked[2]) - 1, Number(asked[3])) : null;
}

const listeners = new Set<() => void>();
/** Turned off on this page: holds where the browser refuses storage, and in a preview */
let offNow = false;

function greetingNow(): HolidayGreeting | null {
  if (offNow) return null;
  const preview = previewDay();
  const now = holidayOn(preview ?? new Date());
  if (!now || preview) return now?.greeting ?? null;
  try {
    if (localStorage.getItem(OFF_KEY) === now.season) return null;
  } catch {
    // Storage unavailable: the decorations show
  }
  return now.greeting;
}

export function turnOffHoliday(): void {
  offNow = true;
  const now = previewDay() ? null : holidayOn(new Date());
  try {
    if (now) localStorage.setItem(OFF_KEY, now.season);
  } catch {
    // Storage unavailable: off until the page is loaded again
  }
  for (const l of listeners) l();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Today's greeting while the decorations are up, else null. Always null in the built page, which knows no date */
export function useHoliday(): HolidayGreeting | null {
  return useSyncExternalStore(subscribe, greetingNow, () => null);
}
