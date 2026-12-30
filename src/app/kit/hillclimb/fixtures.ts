import { carPhysics } from "@/lib/cars/f1-mod-physics";
import type { CarId } from "@/lib/cars/car-registry";
import { batchCars, batchOfPhysics, curatedGrid, HILL_BATCHES, type HillBatchId } from "@/lib/hillclimb/batches";
import type { HillPace, HillRun, HillRunStatus } from "@/lib/hillclimb/pace";
import { closeBatch, DEFAULT_HILL_SETTINGS, newWeekend, nextSession, qualified, recordRun, beginRun, startSaturday, startSunday, type HillContext, type HillWeekend } from "@/lib/hillclimb/weekend";

/** The hill of the kit: Goodwood's own lengths, no circuit loaded */
export const KIT_FINISH_S = 1888;
export const KIT_GATES = [610, 1190] as const;
const TIME_S: Record<HillBatchId, number> = { road: 62.4, classic: 55.1, touring: 51.8, gt: 47.6, prototype: 44.2, formula: 41.3 };

/** Made-up times: a batch's own, a little apart from car to car */
const secondsOf = (p: Parameters<HillPace["referenceMs"]>[0]): number => {
  const batch = batchOfPhysics(p) ?? "gt";
  return TIME_S[batch] + 0.4 * HILL_BATCHES[batch].findIndex((id) => carPhysics(id) === p);
};
const pace: HillPace = {
  referenceMs: (p) => 1000 * secondsOf(p),
  roadFactor: (_, road) => (road.waterMm > 0 ? 1.13 : 1),
  plan: (p, road) => {
    const timeS = secondsOf(p) * (road.waterMm > 0 ? 1.13 : 1);
    return { timeS, splitsS: [timeS * 0.34, timeS * 0.62], finishMs: 60, clockS: Float32Array.from({ length: 200 }, (_, i) => (timeS * i) / 189), stepM: KIT_FINISH_S / 189 };
  },
};
let clock = Date.UTC(2026, 6, 3, 9);
export const KIT_CONTEXT: HillContext = { pace, recordMs: () => null, cars: (b) => batchCars(b), now: () => (clock += 60_000) };

export const kitRun = (w: HillWeekend, i: number, off: number, status: HillRunStatus = "clean"): HillWeekend => {
  const ms = Math.round(pace.referenceMs(w.entries[i].physics) * (1 + off));
  const run: HillRun = status === "dnf" ? { status, ms: null, splits: [Math.round(ms * 0.34), null] } : { status, ms, splits: [Math.round(ms * 0.34), Math.round(ms * 0.62)] };
  return recordRun(beginRun(w, i, KIT_CONTEXT), i, run, KIT_CONTEXT);
};

const start = (cars: CarId[], festival: boolean, weather: "classic" | "dry" | "british" = "classic", mulligans = 0): HillWeekend =>
  newWeekend({
    id: "kit",
    seed: 20260703,
    trackId: "goodwood",
    format: festival ? "festival" : "single",
    settings: { ...DEFAULT_HILL_SETTINGS, weather, mulligans },
    playerCode: "KIT",
    picks: cars.map((car) => ({ car, batch: batchOfPhysics(carPhysics(car))!, physics: carPhysics(car) })),
    now: clock,
  });
const festivalCars = () => curatedGrid().map((p) => p.car);
const all = (w: HillWeekend, f: (w: HillWeekend, i: number) => HillWeekend) => w.entries.reduce((x, _, i) => f(x, i), w);
const qualify = (w: HillWeekend, off: (i: number) => number): HillWeekend => all(w, (x, i) => kitRun(kitRun(x, i, off(i) + 0.006), i, off(i)));
const finals = (w: HillWeekend, off: (i: number) => number): HillWeekend =>
  all(w, (x, i) => closeBatch(qualified(x, i) && nextSession(x, i) ? kitRun(x, i, off(i)) : x, i, KIT_CONTEXT));

const practised = (festival: boolean) => all(start(festival ? festivalCars() : ["amg-gt3"], festival, "classic", 2), (w, i) => kitRun(kitRun(w, i, 0.03, "invalid"), i, 0.02));
const saturday = (festival: boolean) => startSaturday(practised(festival), KIT_CONTEXT);
const sunday = (festival: boolean) => startSunday(qualify(saturday(festival), (i) => 0.012 + 0.004 * i), KIT_CONTEXT);

/** Every state of the weekend the screens show, by `?state=` */
export const HILL_KIT_STATES: Readonly<Record<string, () => HillWeekend | null>> = {
  setup: () => null,
  friday: () => start(["amg-gt3"], false),
  "friday-practised": () => practised(false),
  "friday-festival": () => practised(true),
  saturday: () => saturday(false),
  "saturday-run": () => kitRun(saturday(false), 0, 0.02),
  "saturday-festival": () => kitRun(kitRun(saturday(true), 0, 0.014), 1, 0.3, "dnf"),
  "saturday-over": () => qualify(saturday(false), () => 0.015),
  sunday: () => sunday(false),
  "sunday-ran": () => kitRun(sunday(false), 0, 0.001),
  "sunday-out": () => startSunday(qualify(saturday(false), () => 0.4), KIT_CONTEXT),
  "sunday-festival": () => sunday(true),
  done: () => finals(sunday(false), () => 0.004),
  "done-festival": () => finals(sunday(true), (i) => [0.004, -0.004, 0.02, 0.001][i] ?? 0.01),
};
